// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { allNamed, items, readobjTree } from "./readobj";
import { byCodeUnits } from "../tree";
import { formatOf } from "./binary-format";

/**
 * The shared libraries a binary names for the loader to load, sorted: a Mach-O file's
 * `LC_LOAD_DYLIB` commands, a PE image's imported DLLs.
 */
export const neededLibraries = async (file: string, readobj: string): Promise<string[]> => {
  await formatOf(file);
  const tree = await readobjTree(readobj, file, ["--needed-libs"]);
  return allNamed(tree, "NeededLibraries")
    .flatMap((list) => items(list))
    .toSorted(byCodeUnits);
};
