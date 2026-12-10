// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Finding, checkHardening } from "./hardening";
import type { Variant } from "../platform";
import { join } from "node:path/posix";
import { linkedFormatOf } from "./binary-format";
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
  const binaries = await Promise.all(
    added.map(async ({ path }): Promise<string[]> => {
      const format = await linkedFormatOf(join(prefix, path));
      if (format === "none") {
        return [];
      }
      return [path];
    }),
  );
  return binaries.flat();
};

/**
 * The hardening findings of every executable and shared library a layer added to the prefix,
 * each naming its file relative to the prefix.
 */
export const checkLayerBinaries = async (
  prefix: string,
  before: Readonly<Map<string, string>>,
  built: Readonly<{ variant: Variant; readobj: string }>,
): Promise<Finding[]> => {
  const binaries = await addedBinaries(prefix, before);
  const found = await Promise.all(
    binaries.map(async (path) => {
      const findings = await checkHardening(join(prefix, path), built.variant, built.readobj);
      return findings.map((finding) => ({ file: path, missing: finding.missing }));
    }),
  );
  return found.flat();
};
