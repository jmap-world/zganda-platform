// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Installs the files of a data component, such as fonts or dictionaries, into a layer's prefix,
 * and records each one with its component in the layer's manifest.
 *
 * The files are the ones the patterns select from the unpacked source. A pattern is a glob
 * relative to the source; one that starts with `!` takes files out of the selection. Each file
 * goes to the layer's directory under its own name, so two files with one name are refused: the
 * later would replace the first without a trace. A pattern that selects nothing is refused too,
 * since upstream has most likely moved the files.
 *
 * Usage: bun src/data-install.ts <source> <prefix> <directory> <manifest> <component> <pattern>...
 * where `directory` and `manifest` are paths below the prefix.
 */

import { Glob, file, write } from "bun";
import { RefusalError, jsonText, mapInBatches, messageOf } from "./lib";
import { basename, dirname, join } from "node:path/posix";
import { copyFile, mkdir } from "node:fs/promises";
import { constants } from "node:fs";
import { isTable } from "./toml-table";
import process from "node:process";

const EXCLUDE = "!";
const FIRST_ARGUMENT = 2;
const PATTERNS_AT = 5;
const FAILURE = 1;
const NONE = 0;
const BEFORE = -1;
const AFTER = 1;
/** Files copied at once, which keeps the open descriptors few. */
const AT_ONCE = 32;

/** What one data component installs, and where. */
export interface DataInstall {
  /** The unpacked source of the component. */
  readonly source: string;
  readonly prefix: string;
  /** The directory the files go to, below the prefix. */
  readonly directory: string;
  /** The manifest of the layer, below the prefix; it lists the files of every component. */
  readonly manifest: string;
  readonly component: string;
  readonly patterns: readonly string[];
}

/** A file of a layer: where it is below the prefix, and the component it came from. */
export interface DataFile {
  readonly component: string;
  readonly path: string;
}

const byPath = (left: Readonly<DataFile>, right: Readonly<DataFile>): number => {
  if (left.path === right.path) {
    return NONE;
  }
  if (left.path < right.path) {
    return BEFORE;
  }
  return AFTER;
};

const isDataFile = (entry: unknown): entry is DataFile =>
  isTable(entry) && typeof entry["component"] === "string" && typeof entry["path"] === "string";

/** The files a manifest lists; none when there is no manifest yet. */
const listed = async (path: string): Promise<DataFile[]> => {
  const manifest = file(path);
  if (!(await manifest.exists())) {
    return [];
  }
  const parsed: unknown = await manifest.json();
  if (!isTable(parsed) || !Array.isArray(parsed["files"]) || !parsed["files"].every(isDataFile)) {
    throw new RefusalError(
      `${path} does not hold a list of files, each with a component and a path`,
    );
  }
  return parsed["files"];
};

/** The paths below the source that one pattern matches; none is refused. */
const matching = async (source: string, pattern: string): Promise<string[]> => {
  const found = await Array.fromAsync(new Glob(pattern).scan({ cwd: source, onlyFiles: true }));
  if (found.length === NONE) {
    throw new RefusalError(`no file in ${source} matches \`${pattern}\``);
  }
  return found;
};

/** The paths below the source that the patterns select, each once, in order. */
export const selected = async (source: string, patterns: readonly string[]): Promise<string[]> => {
  const excluded = patterns
    .filter((pattern) => pattern.startsWith(EXCLUDE))
    .map((pattern) => pattern.slice(EXCLUDE.length));
  const included = patterns.filter((pattern) => !pattern.startsWith(EXCLUDE));
  const matches = await Promise.all(
    included.map(async (pattern) => {
      const found = await matching(source, pattern);
      return found;
    }),
  );
  return [...new Set(matches.flat())]
    .filter((path) => !excluded.some((pattern) => new Glob(pattern).match(path)))
    .toSorted();
};

/** Copies one file, refusing to replace one that is there. */
const copyNew = async (from: string, to: string): Promise<void> => {
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new RefusalError(`${to} is installed already, and ${from} has the same name`);
    }
    throw error;
  }
};

/** Copies the files into the layer's directory, and returns where each one is below the prefix. */
const copied = async (
  job: Readonly<DataInstall>,
  paths: readonly string[],
): Promise<DataFile[]> => {
  const { component, directory, prefix, source } = job;
  await mkdir(join(prefix, directory), { recursive: true });
  return mapInBatches(paths, AT_ONCE, async (path) => {
    const target = join(directory, basename(path));
    await copyNew(join(source, path), join(prefix, target));
    return { component, path: target };
  });
};

/** Writes the manifest again with the new files added, in the order of their paths. */
const recorded = async (manifest: string, added: readonly DataFile[]): Promise<void> => {
  const files = [...(await listed(manifest)), ...added].toSorted(byPath);
  await mkdir(dirname(manifest), { recursive: true });
  await write(manifest, jsonText({ files }));
};

/** Installs the selected files into the prefix and adds them to the layer's manifest. */
export const installData = async (job: Readonly<DataInstall>): Promise<void> => {
  const paths = await selected(job.source, job.patterns);
  if (paths.length === NONE) {
    throw new RefusalError(`the patterns of \`${job.component}\` select no file in ${job.source}`);
  }
  await recorded(join(job.prefix, job.manifest), await copied(job, paths));
};

const main = async (args: readonly string[]): Promise<void> => {
  const [source = "", prefix = "", directory = "", manifest = "", component = "", ...patterns] =
    args;
  if (args.length <= PATTERNS_AT) {
    throw new RefusalError(
      "usage: bun src/data-install.ts <source> <prefix> <directory> <manifest> <component> <pattern>...",
    );
  }
  await installData({ component, directory, manifest, patterns, prefix, source });
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(FIRST_ARGUMENT));
  } catch (error) {
    process.stderr.write(`data-install: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
