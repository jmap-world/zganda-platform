// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, type Environment, readEnvironment, readPins } from "./pins";
import { DPKG_QUERY_FORMAT, readAptProbe, readProbe } from "./probe";
import { type LayerSpec, builtAs, layerNamed } from "./layers";
import { type Placed, pullPublished, readPlaced } from "./publish/pull";
import { RefusalError, eachInOrder, messageOf, run } from "./lib";
import { type Variant, hostPlatform, variantById } from "./platform";
import { aptInstall, aptPackagesOf } from "./apt-install";
import { assetKeyOf, layerComponents } from "./build-steps";
import { buildPathsOf, pathsOutput } from "./build-paths";
import { fetchRelease, platformsToVerify, verifyReleases } from "./llvm-signatures";
import { patternOf, unpackBelow } from "./below";
import { bannerOf } from "./build-inputs";
import { fetchSource } from "./fetch";
import { file } from "bun";
import { join } from "node:path/posix";
import { layerNameOf } from "./layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { recipeOf } from "./recipes";

/**
 * The commands the build workflow's jobs run around `build.ts`: the apt install and the probes
 * the plan computes the identities from, the fixed directories the build uses, for the workflow
 * to make, the downloads made before the build, and the unpacking of the layers below, from this
 * run's artifacts or from GHCR. Nothing here decides a byte the build produces: what does lives
 * in the modules it calls.
 */
const USAGE = [
  "usage: bun src/job.ts apt-install [<layer>]",
  "       bun src/job.ts probe-apt | probe-msvc",
  "       bun src/job.ts fetch-msvc [--cache <dir>]",
  "       bun src/job.ts fetch <layer> [--variant <id>] [--cache <dir>]",
  "       bun src/job.ts paths",
  "       bun src/job.ts pattern <below.json>",
  "       bun src/job.ts pull <below.json> <directory>",
  "       bun src/job.ts unpack <below.json> <artifacts directory>",
  "       bun src/job.ts verify-llvm <toolchain entries.json> [--cache <dir>]",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;
const TWO = 2;

/** The `[[apt]]` packages of the job named, a layer or another, or every one of them. */
const packagesOf = (env: Readonly<Environment>, job?: string): string[] => {
  if (typeof job !== "string") {
    return aptPackagesOf(env);
  }
  if (job === "smoke" || job === "verify-llvm") {
    return aptPackagesOf(env, job);
  }
  return aptPackagesOf(env, layerNameOf(job));
};

/**
 * Installs the `[[apt]]` packages whose `jobs` include the layer, or every one of them for the
 * probe.
 */
const installApt = async (layer?: string): Promise<string> => {
  const env = await readEnvironment();
  const packages = packagesOf(env, layer);
  await aptInstall(packages);
  return `installed ${packages.join(" ")}`;
};

/** The closure of every `[[apt]]` package and its installed versions, as one line of JSON. */
const probeApt = async (): Promise<string> => {
  const [env, installed] = await Promise.all([
    readEnvironment(),
    run(["dpkg-query", "-W", "-f", DPKG_QUERY_FORMAT]),
  ]);
  return JSON.stringify(readAptProbe(installed, env.apt));
};

/**
 * The Windows SDK vcvarsall set up, as one line of JSON, once `cl` is checked to be the pinned
 * compiler.
 */
const probeMsvc = async (): Promise<string> => {
  const [env, banner] = await Promise.all([readEnvironment(), bannerOf("cl")]);
  return JSON.stringify(readProbe(process.env, banner, env.msvc.compiler));
};

/**
 * Downloads the pinned Build Tools bootstrapper, checked against its pinned sha256, and prints
 * its path and the compiler it installs as `bootstrapper=` and `compiler=` lines, for a step's
 * outputs.
 */
const fetchMsvc = async (args: readonly string[]): Promise<string> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: { cache: { type: "string" } },
  });
  if (positionals.length > NONE) {
    throw new RefusalError(USAGE);
  }
  const { msvc } = await readEnvironment();
  const source = {
    name: "vs-buildtools",
    sha256: msvc.sha256,
    url: msvc.url,
    version: msvc.version,
  };
  const bootstrapper = await fetchSource(source, "source", values.cache ?? "build/sources");
  return `bootstrapper=${bootstrapper}\ncompiler=${msvc.compiler}`;
};

/** The layer and variant `fetch` names, and the cache it downloads into. */
interface FetchRequest {
  readonly layer: LayerSpec;
  /** The variant the layer is built as; absent for a layer of every platform. */
  readonly built?: Variant;
  readonly cache: string;
}

const fetchRequestOf = (args: readonly string[]): FetchRequest => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: { cache: { type: "string" }, variant: { type: "string" } },
  });
  const [name = "", ...rest] = positionals;
  if (rest.length > NONE) {
    throw new RefusalError(USAGE);
  }
  const layer = layerNamed(layerNameOf(name));
  const cache = values.cache ?? "build/sources";
  if (typeof values.variant !== "string") {
    return { cache, layer };
  }
  return { built: builtAs(layer, variantById(values.variant)), cache, layer };
};

/**
 * Downloads one component's files into the cache: its source, or the platform's asset. LLVM's
 * release also brings the Sigstore bundles the toolchain build checks, and on Linux its source.
 */
const fetchComponent = async (
  component: Readonly<Component>,
  cache: string,
  built?: Variant,
): Promise<string[]> => {
  if (component.build === "llvm-release" && built) {
    const fetched = await fetchRelease(component, built.platform, cache);
    return fetched;
  }
  return [await fetchSource(component, assetKeyOf(built), cache)];
};

/**
 * Downloads the sources of a layer's components into the cache, after checking that every
 * component has a recipe, so that the build that follows reads them from the cache alone.
 */
const fetchLayer = async (args: readonly string[]): Promise<string> => {
  const { built, cache, layer } = fetchRequestOf(args);
  const pins = await readPins("pins", { forBuild: true });
  const components: readonly Component[] = layerComponents(layer, pins, built);
  for (const component of components) {
    recipeOf(component);
  }
  const fetched: string[] = [];
  await eachInOrder(components, async (component) => {
    fetched.push(...(await fetchComponent(component, cache, built)));
  });
  return fetched.join("\n");
};

/** The component built as LLVM's release: the toolchain. */
const llvmComponent = async (): Promise<Component> => {
  const pins = await readPins("pins", { forBuild: true });
  const llvm = pins.find((component) => component.build === "llvm-release");
  if (!llvm) {
    throw new RefusalError("no component of pins/ is built as `llvm-release`");
  }
  return llvm;
};

/**
 * Checks the OpenPGP signature and the Sigstore bundle of every LLVM release file that the
 * toolchain entries built in this run unpack, before any of them starts.
 */
const verifyLlvm = async (args: readonly string[]): Promise<string> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: { cache: { type: "string" } },
  });
  const [entriesFile = "", ...rest] = positionals;
  if (entriesFile === "" || rest.length > NONE) {
    throw new RefusalError(USAGE);
  }
  const platforms = platformsToVerify(JSON.parse(await file(entriesFile).text()), entriesFile);
  const llvm = await llvmComponent();
  const cache = values.cache ?? "build/sources";
  const checked = await verifyReleases(llvm, platforms, {
    cache,
    repoRoot: ".",
    scratch: join(cache, "keys"),
  });
  return checked.join("\n");
};

/**
 * The step outputs that say where the layers listed come from: `pattern`, the artifacts of this
 * run to download, empty when there are none, and `published`, how many come from GHCR.
 */
const artifactsOf = (placed: readonly Placed[]): string => {
  const built = placed.filter((entry) => entry.build);
  const published = `published=${String(placed.length - built.length)}`;
  if (built.length === NONE) {
    return `pattern=\n${published}`;
  }
  return `pattern=${patternOf(built)}\n${published}`;
};

/** Refuses arguments that do not fit a command, with the usage of every command. */
const expectArgs = (args: readonly string[], least: number, most: number): void => {
  if (args.length < least || args.length > most || args.includes("")) {
    throw new RefusalError(USAGE);
  }
};

/** Each command, given the arguments after its name. */
const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string> | string>> = {
  "apt-install": async (args) => {
    expectArgs(args, NONE, ONE);
    const installed = await installApt(args.at(NONE));
    return installed;
  },
  fetch: async (args) => {
    const fetched = await fetchLayer(args);
    return fetched;
  },
  "fetch-msvc": async (args) => {
    const fetched = await fetchMsvc(args);
    return fetched;
  },
  paths: (args) => {
    expectArgs(args, NONE, NONE);
    return pathsOutput(hostPlatform());
  },
  pattern: async (args) => {
    expectArgs(args, ONE, ONE);
    const placed = await readPlaced(args.join(""));
    return artifactsOf(placed);
  },
  "probe-apt": async (args) => {
    expectArgs(args, NONE, NONE);
    const probed = await probeApt();
    return probed;
  },
  "probe-msvc": async (args) => {
    expectArgs(args, NONE, NONE);
    const probed = await probeMsvc();
    return probed;
  },
  pull: async (args) => {
    expectArgs(args, TWO, TWO);
    const [placed = "", dir = ""] = args;
    const pulled = await pullPublished(await readPlaced(placed), dir);
    return pulled;
  },
  unpack: async (args) => {
    expectArgs(args, TWO, TWO);
    const [below = "", artifacts = ""] = args;
    const unpacked = await unpackBelow(below, artifacts, buildPathsOf(hostPlatform()).prefix);
    return unpacked;
  },
  "verify-llvm": async (args) => {
    const checked = await verifyLlvm(args);
    return checked;
  },
};

const main = async (args: readonly string[]): Promise<string> => {
  const [name = "", ...rest] = args;
  const { [name]: command } = COMMANDS;
  if (!command) {
    throw new RefusalError(USAGE);
  }
  const printed = await command(rest);
  return printed;
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await main(process.argv.slice(FIRST_ARGUMENT))}\n`);
  } catch (error) {
    process.stderr.write(`job: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
