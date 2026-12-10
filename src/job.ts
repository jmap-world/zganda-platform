// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, type Environment, readEnvironment, readPins } from "./pins";
import { DPKG_QUERY_FORMAT, readAptProbe, readProbe } from "./probe";
import { type LayerSpec, builtAs, layerNamed } from "./layers";
import { RefusalError, eachInOrder, messageOf, run } from "./lib";
import { type Variant, hostPlatform, variantById } from "./platform";
import { aptInstall, aptPackagesOf } from "./apt-install";
import { assetKeyOf, layerComponents } from "./build-steps";
import { patternOf, readBelow, unpackBelow } from "./below";
import { bannerOf } from "./build-inputs";
import { buildPathsOf } from "./build-paths";
import { fetchRelease } from "./llvm-signatures";
import { fetchSource } from "./fetch";
import { layerNameOf } from "./layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { recipeOf } from "./recipes";

/**
 * The commands the build workflow's jobs run around `build.ts`: the apt install and the probes
 * the plan computes the identities from, the downloads made before the build, and the unpacking
 * of the layers below. Nothing here decides a byte the build produces: what does lives in the
 * modules it calls.
 */
const USAGE = [
  "usage: bun src/job.ts apt-install [<layer>]",
  "       bun src/job.ts probe-apt | probe-msvc",
  "       bun src/job.ts fetch <layer> [--variant <id>] [--cache <dir>]",
  "       bun src/job.ts pattern <below.json>",
  "       bun src/job.ts unpack <below.json> <artifacts directory>",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;
const TWO = 2;

/** The `[[apt]]` packages of the layer named, or every one of them. */
const packagesOf = (env: Readonly<Environment>, layer?: string): string[] => {
  if (typeof layer !== "string") {
    return aptPackagesOf(env);
  }
  return aptPackagesOf(env, layerNameOf(layer));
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

/** The MSVC versions vcvarsall set up, as one line of JSON. */
const probeMsvc = async (): Promise<string> => {
  const banner = await bannerOf("cl");
  return JSON.stringify(readProbe(process.env, banner));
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
 * release also brings the files the toolchain build checks its signatures with, and on Linux its
 * source.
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

/** Refuses arguments that do not fit a command, with the usage of every command. */
const expectArgs = (args: readonly string[], least: number, most: number): void => {
  if (args.length < least || args.length > most || args.includes("")) {
    throw new RefusalError(USAGE);
  }
};

/** Each command, given the arguments after its name. */
const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  "apt-install": async (args) => {
    expectArgs(args, NONE, ONE);
    const installed = await installApt(args.at(NONE));
    return installed;
  },
  fetch: async (args) => {
    const fetched = await fetchLayer(args);
    return fetched;
  },
  pattern: async (args) => {
    expectArgs(args, ONE, ONE);
    const below = await readBelow(args.join(""));
    return patternOf(below);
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
  unpack: async (args) => {
    expectArgs(args, TWO, TWO);
    const [below = "", artifacts = ""] = args;
    const unpacked = await unpackBelow(below, artifacts, buildPathsOf(hostPlatform()).prefix);
    return unpacked;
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
