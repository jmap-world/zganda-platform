// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, type LayerName, readEnvironment, readPins } from "./pins";
import { DPKG_QUERY_FORMAT, readAptProbe, readProbe } from "./probe";
import { type LayerSpec, builtAs, layerNamed } from "./layers";
import { RefusalError, eachInOrder, messageOf, run } from "./lib";
import { type Variant, hostPlatform, variantById } from "./platform";
import { assetKeyOf, layerComponents } from "./build-steps";
import { copyFile, readdir } from "node:fs/promises";
import { bannerOf } from "./build-inputs";
import { buildPathsOf } from "./build-paths";
import { fetchSource } from "./fetch";
import { file } from "bun";
import { isTable } from "./toml-table";
import { join } from "node:path/posix";
import { layerNameOf } from "./layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { recipeOf } from "./recipes";
import { unpackLayer } from "./unpack";

/**
 * The commands the build workflow's jobs run around `build.ts`: the probes the plan computes the
 * identities from, the apt packages a job installs, the downloads made before the build loses
 * its network, and the unpacking of the layers below.
 */

const USAGE = [
  "usage: bun src/job.ts apt-packages [<layer>]",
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
const SHA256 = /^[0-9a-f]{64}$/u;

/** A layer the plan puts below another, as the plan's JSON gives it. */
interface Below {
  readonly layer: LayerName;
  readonly key: string;
  readonly identity: string;
}

/**
 * The `[[apt]]` packages a Linux job installs, separated by spaces: those whose `jobs` include
 * the layer, or every one of them for the probe.
 */
const aptPackages = async (layer?: string): Promise<string> => {
  const env = await readEnvironment();
  const wanted = env.apt.filter((entry) => {
    if (typeof layer !== "string") {
      return true;
    }
    return entry.jobs.some((job) => job === layerNameOf(layer));
  });
  return wanted.map((entry) => entry.name).join(" ");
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
    fetched.push(await fetchSource(component, assetKeyOf(built), cache));
  });
  return fetched.join("\n");
};

/** The layers below, from the JSON file the workflow wrote the plan's `below` into. */
const readBelow = async (path: string): Promise<Below[]> => {
  const parsed: unknown = JSON.parse(await file(path).text());
  if (!Array.isArray(parsed)) {
    throw new RefusalError(`${path} must hold the plan's \`below\`: a list of layers`);
  }
  return parsed.map((entry: unknown) => {
    if (
      !isTable(entry) ||
      typeof entry["layer"] !== "string" ||
      typeof entry["key"] !== "string" ||
      typeof entry["identity"] !== "string" ||
      !SHA256.test(entry["identity"])
    ) {
      throw new RefusalError(`${path}: each layer below needs its layer, key and identity`);
    }
    return { identity: entry["identity"], key: entry["key"], layer: layerNameOf(entry["layer"]) };
  });
};

/** The artifact a layer job uploads its archive and record as. */
export const artifactName = (below: Below): string =>
  `layer-${below.layer}-${below.key}-${below.identity}`;

/**
 * The pattern that makes the artifact download take exactly the layers below. The download reads
 * it with minimatch, which expands `{a,b}` but leaves a single name in braces as it is.
 */
export const patternOf = (below: readonly Below[]): string => {
  const names = below.map((entry) => artifactName(entry));
  if (names.length === ONE) {
    return names.join("");
  }
  return `{${names.join(",")}}`;
};

/** The file name of a layer's record. */
const recordOf = (below: Below): string => `${below.layer}-${below.key}.record.json`;

/** The identity a layer's record holds, which must be the one the plan expects. */
const checkRecord = async (path: string, below: Below): Promise<void> => {
  const record: unknown = JSON.parse(await file(path).text());
  if (!isTable(record) || record["identity"] !== below.identity) {
    throw new RefusalError(
      `${path} is not the record of ${below.layer}@${below.key} with identity ${below.identity}`,
    );
  }
};

/**
 * Unpacks each layer below, in build order, from the directory the artifacts were downloaded
 * into, one directory per artifact, into the prefix, and puts its record beside it. A layer
 * that was not downloaded, or whose record holds another identity, is refused before anything
 * is unpacked.
 */
export const unpackBelow = async (
  belowFile: string,
  artifacts: string,
  prefix: string,
): Promise<string> => {
  const below = await readBelow(belowFile);
  const downloaded = await readdir(artifacts).catch((): string[] => []);
  const missing = below.filter((entry) => !downloaded.includes(artifactName(entry)));
  if (missing.length > NONE) {
    throw new RefusalError(
      `the layers below were not downloaded: ${missing.map((entry) => artifactName(entry)).join(", ")}`,
    );
  }
  await eachInOrder(below, async (entry) => {
    await checkRecord(join(artifacts, artifactName(entry), recordOf(entry)), entry);
  });
  await eachInOrder(below, async (entry) => {
    const dir = join(artifacts, artifactName(entry));
    const record = recordOf(entry);
    await unpackLayer(join(dir, `${entry.layer}-${entry.key}.tar.gz`), prefix);
    await copyFile(join(dir, record), join(prefix, record));
  });
  return below.map((entry) => `${entry.layer}@${entry.key}`).join("\n");
};

/** Refuses arguments that do not fit a command, with the usage of every command. */
const expectArgs = (args: readonly string[], least: number, most: number): void => {
  if (args.length < least || args.length > most || args.includes("")) {
    throw new RefusalError(USAGE);
  }
};

/** Each command, given the arguments after its name. */
const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  "apt-packages": async (args) => {
    expectArgs(args, NONE, ONE);
    const names = await aptPackages(args.at(NONE));
    return names;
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
