// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readEnvironment, readPins } from "./pins";
import { type LayerSpec, builtAs, layerNamed } from "./layers";
import { RefusalError, eachInOrder, messageOf } from "./lib";
import { type Variant, hostPlatform, variantById } from "./platform";
import { assetKeyOf, layerComponents } from "./build-steps";
import { buildPathsOf, pathsOutput } from "./build-paths";
import { fetchRelease, platformsToVerify, verifyReleases } from "./llvm-signatures";
import { installFor, probeApt } from "./apt-install";
import { isSnapshot, snapshotOf } from "./apt-snapshot";
import { locateBelow, storedNow } from "./locate";
import { locatedOutput, parseBelow, readBelow, readLocated, unpackBelow } from "./below";
import { bannerOf } from "./build-inputs";
import { fetchSource } from "./fetch";
import { file } from "bun";
import { join } from "node:path/posix";
import { layerNameOf } from "./layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { pullPublished } from "./publish/pull";
import { readProbe } from "./probe";
import { recipeOf } from "./recipes";
import { runOf } from "./run-context";

/**
 * The commands the workflows' probe and layer jobs run around `build.ts`: the snapshot of
 * Ubuntu's archive a run installs from, the apt install and the probes the plan computes the
 * identities from, the fixed directories the build uses, for the workflow to make, the downloads
 * made before the build, where each layer is stored, and the unpacking of the layers below, from
 * artifacts or from GHCR. Nothing here decides a byte the build produces: what does lives in the
 * modules it calls.
 */
const USAGE = [
  "usage: bun src/job.ts snapshot",
  "       bun src/job.ts apt-install [<layer>] --snapshot <id>",
  "       bun src/job.ts probe-apt --snapshot <id>",
  "       bun src/job.ts probe-msvc",
  "       bun src/job.ts fetch-msvc [--cache <dir>]",
  "       bun src/job.ts fetch <layer> [--variant <id>] [--cache <dir>]",
  "       bun src/job.ts paths",
  "       bun src/job.ts locate <below.json> [--cold]",
  "       bun src/job.ts stored <layer> <key> <identity>",
  "       bun src/job.ts pull <located.json> <directory>",
  "       bun src/job.ts unpack <below.json> <artifacts directory>",
  "       bun src/job.ts verify-llvm <toolchain entries.json> [--cache <dir>]",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;

/** The arguments of an apt command, `[<job>] --snapshot <id>`, with at most `most` positionals. */
const aptArgsOf = (
  args: readonly string[],
  most: number,
): { readonly job: string | undefined; readonly snapshot: string } => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: { snapshot: { type: "string" } },
  });
  const { snapshot = "" } = values;
  if (positionals.length > most || positionals.includes("")) {
    throw new RefusalError(USAGE);
  }
  if (!isSnapshot(snapshot)) {
    throw new RefusalError(
      `\`--snapshot\` needs the id \`bun src/job.ts snapshot\` prints, such as ${snapshotOf(new Date())}, not ${JSON.stringify(snapshot)}`,
    );
  }
  return { job: positionals.at(NONE), snapshot };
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

/** Refuses arguments that do not fit a command, with the usage of every command. */
const expectArgs = (args: readonly string[], least: number, most: number): void => {
  if (args.length < least || args.length > most || args.includes("")) {
    throw new RefusalError(USAGE);
  }
};

/** Each command, given the arguments after its name. */
const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string> | string>> = {
  "apt-install": async (args) => {
    const { job, snapshot } = aptArgsOf(args, ONE);
    const installed = await installFor(snapshot, job);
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
  locate: async (args) => {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      args: [...args],
      options: { cold: { type: "boolean" } },
    });
    expectArgs(positionals, ONE, ONE);
    const located = await locateBelow(
      await readBelow(positionals.join("")),
      runOf(process.env),
      values.cold === true,
    );
    return locatedOutput(located);
  },
  paths: (args) => {
    expectArgs(args, NONE, NONE);
    return pathsOutput(hostPlatform());
  },
  "probe-apt": async (args) => {
    const { snapshot } = aptArgsOf(args, NONE);
    const probed = await probeApt(snapshot);
    return probed;
  },
  "probe-msvc": async (args) => {
    expectArgs(args, NONE, NONE);
    const probed = await probeMsvc();
    return probed;
  },
  pull: async (args) => {
    expectArgs(args, TWO, TWO);
    const [located = "", dir = ""] = args;
    const pulled = await pullPublished(await readLocated(located), dir);
    return pulled;
  },
  snapshot: (args) => {
    expectArgs(args, NONE, NONE);
    return `snapshot=${snapshotOf(new Date())}`;
  },
  stored: async (args) => {
    expectArgs(args, THREE, THREE);
    const [layer = "", key = "", identity = ""] = args;
    const [below] = parseBelow([{ identity, key, layer }], "the arguments");
    if (!below) {
      throw new RefusalError(USAGE);
    }
    const stored = await storedNow(below, runOf(process.env));
    return stored;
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
