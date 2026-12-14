// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, mapInBatches, sha256File } from "./lib";
import { byCodeUnits, walkTree } from "./tree";
import { CryptoHasher } from "bun";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { readlink } from "node:fs/promises";

const NONE = 0;

const linkSum = (target: string): string =>
  new CryptoHasher("sha256").update(`symlink\0${target}`).digest("hex");

/** The value `snapshot` records for one path. */
const sumOfPath = async (prefix: string, path: string, kind: string): Promise<string> => {
  const at = join(prefix, path);
  if (kind === "file") {
    const sum = await sha256File(at);
    return sum;
  }
  if (kind === "symlink") {
    const target = await readlink(at);
    return linkSum(target);
  }
  throw new RefusalError(`${at} is neither a file, a directory nor a symbolic link`);
};

/**
 * Relative path → SHA-256 of every file under `prefix`. A symbolic link counts by its target, so
 * that pointing it elsewhere is a change too. Files are read a few at a time: a prefix can hold
 * far more files than a process may have open at once.
 */
export const snapshot = async (prefix: string): Promise<Map<string, string>> => {
  const entries = await walkTree(prefix);
  const sums = await mapInBatches(
    entries,
    availableParallelism(),
    async ({ kind, path }) => [path, await sumOfPath(prefix, path, kind)] as const,
  );
  return new Map(sums);
};

/** How a path of the snapshot differs now. */
const changeOf = (path: string, after: Readonly<Map<string, string>>): string => {
  if (after.has(path)) {
    return `${path} (changed)`;
  }
  return `${path} (removed)`;
};

/**
 * The files added under `prefix` since `before` was taken, sorted. A layer's archive holds only
 * what its own build added; a build that changed or removed a file of a layer below would ship a
 * prefix that no archive reproduces, so that is refused, naming every such file.
 */
export const addedFiles = async (
  before: Readonly<Map<string, string>>,
  prefix: string,
): Promise<string[]> => {
  const after = await snapshot(prefix);
  const changed = [...before.keys()].filter((path) => after.get(path) !== before.get(path));
  if (changed.length > NONE) {
    const named = changed.map((path) => changeOf(path, after));
    throw new RefusalError(
      `the build changed files of the layers below in ${prefix}: ${named.join(", ")}`,
    );
  }
  return [...after.keys()].filter((path) => !before.has(path)).toSorted(byCodeUnits);
};
