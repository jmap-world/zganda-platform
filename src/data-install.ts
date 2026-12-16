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
 * A pattern that starts with `tree:` selects licence and copyright files. They keep their path
 * below the source and go to `<licenses>/<component>/`, because the files of many projects share
 * names such as `README.txt` and only their directory tells them apart.
 *
 * A pattern that starts with `fallback:` selects files that are installed only for a family that
 * no other data pattern selected a file for, such as the static fonts of a family that has no
 * variable font. A family is the first two directories of a path, `fonts/NotoSans`. A family that
 * gains a better file at upstream then switches to it, and a new family is picked up, with no
 * list to keep.
 *
 * Usage: bun src/data-install.ts <source> <prefix> <directory> <licenses> <manifest> <component>
 *   <pattern>...
 * where `directory`, `licenses` and `manifest` are paths below the prefix.
 */

import { Glob, file, write } from "bun";
import { RefusalError, jsonText, mapInBatches, messageOf } from "./lib";
import { basename, dirname, join } from "node:path/posix";
import { copyFile, mkdir } from "node:fs/promises";
import { constants } from "node:fs";
import { isTable } from "./toml-table";
import process from "node:process";

const EXCLUDE = "!";
const TREE = "tree:";
const FALLBACK = "fallback:";
const FAMILY_DEPTH = 2;
const FIRST_ARGUMENT = 2;
const PATTERNS_AT = 6;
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
  /** The directory of the licence files, below the prefix; each component has one in it. */
  readonly licenses: string;
  /** The manifest of the layer, below the prefix; it lists the files of every component. */
  readonly manifest: string;
  readonly component: string;
  readonly patterns: readonly string[];
}

/** A file of a layer: where it is below the prefix, the component it came from, and its kind. */
export interface DataFile {
  readonly component: string;
  /** `data` for a font or a dictionary, `licence` for a licence or README file. */
  readonly kind: "data" | "licence";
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
  isTable(entry) &&
  typeof entry["component"] === "string" &&
  typeof entry["path"] === "string" &&
  (entry["kind"] === "data" || entry["kind"] === "licence");

/** The files a manifest lists; none when there is no manifest yet. */
const listed = async (path: string): Promise<DataFile[]> => {
  const manifest = file(path);
  if (!(await manifest.exists())) {
    return [];
  }
  const parsed: unknown = await manifest.json();
  if (!isTable(parsed) || !Array.isArray(parsed["files"]) || !parsed["files"].every(isDataFile)) {
    throw new RefusalError(
      `${path} does not hold a list of files, each with a component, a kind and a path`,
    );
  }
  return parsed["files"];
};

/**
 * The paths below the source that one pattern matches, with forward slashes; none is refused.
 * The scan gives Windows' backslashes on Windows, and every path here is joined, split into its
 * family and written to the manifest as a POSIX path.
 */
const matching = async (source: string, pattern: string): Promise<string[]> => {
  const found = await Array.fromAsync(new Glob(pattern).scan({ cwd: source, onlyFiles: true }));
  if (found.length === NONE) {
    throw new RefusalError(`no file in ${source} matches \`${pattern}\``);
  }
  return found.map((path) => path.replaceAll("\\", "/"));
};

/** The paths below the source that some patterns select, less the excluded, each once. */
const chosen = async (
  source: string,
  included: readonly string[],
  excluded: readonly string[],
): Promise<string[]> => {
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

/** The family of a path: its first directories. */
const familyOf = (path: string): string => path.split("/").slice(NONE, FAMILY_DEPTH).join("/");

/** The patterns that start with a prefix, without it. */
const withPrefix = (patterns: readonly string[], prefix: string): string[] =>
  patterns
    .filter((pattern) => pattern.startsWith(prefix))
    .map((pattern) => pattern.slice(prefix.length));

/** The files the patterns select: the data files, and the licence files with their paths kept. */
export const selected = async (
  source: string,
  patterns: readonly string[],
): Promise<{ readonly data: string[]; readonly licenses: string[] }> => {
  const excluded = withPrefix(patterns, EXCLUDE);
  const included = patterns.filter((pattern) => !pattern.startsWith(EXCLUDE));
  const primary = included.filter(
    (pattern) => !pattern.startsWith(TREE) && !pattern.startsWith(FALLBACK),
  );
  const [first, fallback, licenses] = await Promise.all([
    chosen(source, primary, excluded),
    chosen(source, withPrefix(included, FALLBACK), excluded),
    chosen(source, withPrefix(included, TREE), excluded),
  ]);
  const covered = new Set(first.map((path) => familyOf(path)));
  const rest = fallback.filter((path) => !covered.has(familyOf(path)));
  return { data: [...first, ...rest].toSorted(), licenses };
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

/** Copies the files to the targets the function names, and returns each one's place below the prefix. */
const copied = async (
  job: Readonly<DataInstall>,
  paths: readonly string[],
  target: Readonly<{ of: (path: string) => string; kind: DataFile["kind"] }>,
): Promise<DataFile[]> => {
  const files = await mapInBatches(paths, AT_ONCE, async (path) => {
    const to = target.of(path);
    await mkdir(join(job.prefix, dirname(to)), { recursive: true });
    await copyNew(join(job.source, path), join(job.prefix, to));
    return { component: job.component, kind: target.kind, path: to };
  });
  return files;
};

/** Writes the manifest again with the new files added, in the order of their paths. */
const recorded = async (manifest: string, added: readonly DataFile[]): Promise<void> => {
  const files = [...(await listed(manifest)), ...added].toSorted(byPath);
  await mkdir(dirname(manifest), { recursive: true });
  await write(manifest, jsonText({ files }));
};

/** Installs the selected files into the prefix and adds them to the layer's manifest. */
export const installData = async (job: Readonly<DataInstall>): Promise<void> => {
  const { data, licenses } = await selected(job.source, job.patterns);
  if (data.length === NONE) {
    throw new RefusalError(`the patterns of \`${job.component}\` select no file in ${job.source}`);
  }
  const added = [
    ...(await copied(job, data, {
      kind: "data",
      of: (path) => join(job.directory, basename(path)),
    })),
    ...(await copied(job, licenses, {
      kind: "licence",
      of: (path) => join(job.licenses, job.component, path),
    })),
  ];
  await recorded(join(job.prefix, job.manifest), added);
};

const main = async (args: readonly string[]): Promise<void> => {
  const [
    source = "",
    prefix = "",
    directory = "",
    licenses = "",
    manifest = "",
    component = "",
    ...patterns
  ] = args;
  if (args.length <= PATTERNS_AT) {
    throw new RefusalError(
      "usage: bun src/data-install.ts <source> <prefix> <directory> <licenses> <manifest> <component> <pattern>...",
    );
  }
  await installData({ component, directory, licenses, manifest, patterns, prefix, source });
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(FIRST_ARGUMENT));
  } catch (error) {
    process.stderr.write(`data-install: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
