// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Dirent } from "node:fs";
import { join } from "node:path/posix";
import { readdir } from "node:fs/promises";

/** What a path in a tree is. Directories are walked into, not listed. */
export type EntryKind = "file" | "symlink" | "other";

export interface TreeEntry {
  /** The path relative to the tree's root, with `/` between names on every platform. */
  readonly path: string;
  readonly kind: EntryKind;
}

const BEFORE = -1;
const AFTER = 1;

/**
 * Orders paths by UTF-16 code units, so that the order is the same on every platform and in
 * every locale.
 */
export const byCodeUnits = (first: string, second: string): number => {
  if (first < second) {
    return BEFORE;
  }
  return AFTER;
};

const kindOf = (
  entry: Readonly<{ isFile: () => boolean; isSymbolicLink: () => boolean }>,
): EntryKind => {
  if (entry.isSymbolicLink()) {
    return "symlink";
  }
  if (entry.isFile()) {
    return "file";
  }
  return "other";
};

const below = (relative: string, name: string): string => {
  if (relative === "") {
    return name;
  }
  return `${relative}/${name}`;
};

const walk = async (root: string, relative: string): Promise<TreeEntry[]> => {
  const entries = await readdir(join(root, relative), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry: Readonly<Dirent>): Promise<TreeEntry[]> => {
      const path = below(relative, entry.name);
      if (entry.isDirectory()) {
        const inside = await walk(root, path);
        return inside;
      }
      return [{ kind: kindOf(entry), path }];
    }),
  );
  return nested.flat();
};

/**
 * Every path under `root` that is not a directory, sorted by `byCodeUnits`. Symbolic links are
 * listed, never followed: a link to a directory outside the tree must not pull that directory in.
 */
export const walkTree = async (root: string): Promise<TreeEntry[]> => {
  const entries = await walk(root, "");
  return entries.toSorted((first, second) => byCodeUnits(first.path, second.path));
};
