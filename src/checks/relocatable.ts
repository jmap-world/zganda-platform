// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { availableParallelism } from "node:os";
import { file } from "bun";
import { join } from "node:path/posix";
import { mapInBatches } from "../lib";
import { walkTree } from "../tree";

/**
 * The suffix of libtool's archives, and the needle reported for one. A `.la` file records the
 * absolute paths of the libraries it names, and nothing reads it once CMake and pkg-config have
 * the same facts, so every build deletes them before packing; one that is left is a fault
 * whatever it contains.
 */
export const LIBTOOL_ARCHIVE = ".la";

// The amount `git` and `diff` read to decide that a file is binary, by finding a NUL in it.
const SNIFF_BYTES = 8192;
const NUL = 0;

export interface BuildPath {
  /** The path of the file, relative to the prefix. */
  readonly file: string;
  readonly needle: string;
}

/** The needles a file holds, or none when it is binary. */
const needlesIn = async (path: string, needles: readonly string[]): Promise<string[]> => {
  const head = await file(path).slice(NUL, SNIFF_BYTES).bytes();
  if (head.includes(NUL)) {
    return [];
  }
  const text = await file(path).text();
  return needles.filter((needle) => text.includes(needle));
};

/**
 * The text files under `prefix` that name a path of the build machine, one entry for each needle
 * a file holds, sorted by file. A layer is unpacked under another path on every consumer, so such
 * a file (a `.pc`, a `.prl`, a CMake package file, a `qt.conf`) would send its reader to a
 * directory that does not exist there. Binary files are not searched: a path compiled into a
 * library is a debug or diagnostic string, which the prefix maps of the compile flags handle,
 * and its bytes cannot be rewritten in place. Every `.la` file is reported.
 *
 * A needle is matched byte for byte, so the caller passes every form in which a build writes a
 * path of the machine:
 * - with forward slashes, and on Windows also with backslashes (`D:\a\build`) and with doubled
 *   backslashes, as C strings and CMake's escaped lists write them (`D:\\a\\build`);
 * - on Windows, with the drive letter in upper and in lower case (`D:/a`, `d:/a`), since tools
 *   disagree on it;
 * - each directory the build used: the prefix, the build tree, the source tree and the
 *   toolchain's location when it is not the prefix.
 *
 * The files in `below`, those of the layers the build started on, are not searched: each layer is
 * checked when it is built, and a layer's record in the prefix names the build's paths on purpose.
 */
export const findBuildPaths = async (
  prefix: string,
  needles: readonly string[],
  below: Readonly<Map<string, string>> = new Map(),
): Promise<BuildPath[]> => {
  const entries = await walkTree(prefix);
  const files = entries.filter((entry) => entry.kind === "file" && !below.has(entry.path));
  const found = await mapInBatches(files, availableParallelism(), async ({ path }) => {
    if (path.endsWith(LIBTOOL_ARCHIVE)) {
      return [{ file: path, needle: LIBTOOL_ARCHIVE }];
    }
    const held = await needlesIn(join(prefix, path), needles);
    return held.map((needle): BuildPath => ({ file: path, needle }));
  });
  return found.flat();
};
