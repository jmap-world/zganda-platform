// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Finding, checkHardening } from "./hardening";
import type { Variant } from "../platform";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { linkedFormatOf } from "./binary-format";
import { mapInBatches } from "../lib";
import { walkTree } from "../tree";

/**
 * The files added under `prefix` since `before` was taken that are executables or shared
 * libraries, by path relative to the prefix. Symbolic links are left out: the file each names is
 * checked itself.
 */
export const addedBinaries = async (
  prefix: string,
  before: Readonly<Map<string, string>>,
): Promise<string[]> => {
  const entries = await walkTree(prefix);
  const added = entries.filter(({ kind, path }) => kind === "file" && !before.has(path));
  const binaries = await mapInBatches(added, availableParallelism(), async ({ path }) => {
    const format = await linkedFormatOf(join(prefix, path));
    if (format === "none") {
      return [];
    }
    return [path];
  });
  return binaries.flat();
};

/**
 * The hardening findings of every executable and shared library a layer added to the prefix,
 * each naming its file relative to the prefix. The paths `unchecked` names are passed over: the
 * layer's build-time-only files.
 */
export const checkLayerBinaries = async (
  prefix: string,
  before: Readonly<Map<string, string>>,
  built: Readonly<{ unchecked: readonly string[]; variant: Variant; readobj: string }>,
): Promise<Finding[]> => {
  const added = await addedBinaries(prefix, before);
  const binaries = added.filter((path) => !built.unchecked.includes(path));
  const found = await mapInBatches(binaries, availableParallelism(), async (path) => {
    const findings = await checkHardening(join(prefix, path), built.variant, built.readobj);
    return findings.map((finding) => ({ file: path, missing: finding.missing }));
  });
  return found.flat();
};
