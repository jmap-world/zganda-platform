// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { allNamed, items, readobjTree } from "./readobj";
import { byCodeUnits } from "../tree";
import { formatOf } from "./binary-format";

/**
 * The shared libraries a binary names for the loader to load, sorted: an ELF file's `DT_NEEDED`
 * entries, a Mach-O file's `LC_LOAD_DYLIB` commands, a PE image's imported DLLs.
 */
export const neededLibraries = async (file: string, readobj: string): Promise<string[]> => {
  await formatOf(file);
  const tree = await readobjTree(readobj, file, ["--needed-libs"]);
  return allNamed(tree, "NeededLibraries")
    .flatMap((list) => items(list))
    .toSorted(byCodeUnits);
};

/**
 * How the libraries a binary needs differ from those it is expected to need: `extra` holds the
 * ones found but not expected, `missing` the ones expected but not found, each sorted.
 */
export const compareNeeds = (
  found: readonly string[],
  expected: readonly string[],
): { extra: string[]; missing: string[] } => {
  const foundSet = new Set(found);
  const expectedSet = new Set(expected);
  return {
    extra: found.filter((name) => !expectedSet.has(name)).toSorted(byCodeUnits),
    missing: expected.filter((name) => !foundSet.has(name)).toSorted(byCodeUnits),
  };
};
