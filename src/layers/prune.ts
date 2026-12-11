// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, eachInOrder, isNotFound, startsWithAny } from "../lib";
import { dirname, join } from "node:path/posix";
import { readdir, rm, rmdir } from "node:fs/promises";
import type { BuildContext } from "../recipes";
import type { LayerName } from "../layer-names";
import { relocateAll } from "./base-relocate";
import { walkTree } from "../tree";

/**
 * What a layer ships of what its components install. Many packages install more than the
 * libraries the later layers link, with no option to leave it out: programs, scripts, data and
 * documentation. What each component installs is recorded, and what the layer does not ship is
 * deleted; before packing, the package files left are made to find the prefix from where the
 * layer is unpacked.
 */
export interface PruneRules {
  readonly layer: LayerName;
  /** The files of each component the layer keeps, by path or by the start of a path. */
  readonly kept: Readonly<Record<string, readonly string[]>>;
  /** What no component without a list of kept files ships, by path or by the start of a path. */
  readonly unshipped: readonly string[];
  /** Components built only for a later component's build, of which nothing is packed. */
  readonly buildOnly: readonly string[];
  /** Kept files that later components build with, deleted before packing. */
  readonly unpacked: Readonly<Record<string, readonly string[]>>;
}

const NONE = 0;

/** What each component a build installed and the layer keeps, by component. */
export type Installed = Readonly<Map<string, readonly string[]>>;

const filesIn = async (prefix: string): Promise<Set<string>> => {
  const entries = await walkTree(prefix);
  return new Set(entries.map((entry) => entry.path));
};

/** Whether a directory exists and holds nothing; any error but a missing directory is thrown. */
const isEmptyDir = async (path: string): Promise<boolean> => {
  try {
    const left = await readdir(path);
    return left.length === NONE;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
};

/** Removes a directory of the prefix and those above it, as long as each is empty. */
const removeEmptyDirs = async (prefix: string, dir: string): Promise<void> => {
  if (dir === "." || dir === "") {
    return;
  }
  if (!(await isEmptyDir(join(prefix, dir)))) {
    return;
  }
  await rmdir(join(prefix, dir));
  await removeEmptyDirs(prefix, dirname(dir));
};

/**
 * Deletes files of the prefix, and the directories they leave empty, so that a package that
 * leaves nothing behind leaves no directory either.
 */
const deleteAll = async (prefix: string, paths: readonly string[]): Promise<void> => {
  await Promise.all(
    paths.map(async (path) => {
      await rm(join(prefix, path), { force: true });
    }),
  );
  const dirs = [...new Set(paths.map((path) => dirname(path)))].toSorted(
    (first, second) => second.length - first.length,
  );
  await eachInOrder(
    dirs.map((dir) => ({ dir })),
    async ({ dir }: Readonly<{ dir: string }>) => {
      await removeEmptyDirs(prefix, dir);
    },
  );
};

/**
 * The kept files a component names in full, not by the start of a path, that it did not install.
 * A component whose options leave out what it is kept for installs other files without failing.
 */
export const missingIn = (
  kept: PruneRules["kept"],
  name: string,
  added: readonly string[],
): string[] => {
  const { [name]: paths = [] } = kept;
  return paths.filter((path) => !/[./]$/u.test(path) && !added.includes(path));
};

/**
 * Deletes what a component installed outside its kept files, given the files of the prefix
 * before it, and returns what is left. A kept file it did not install stops the build.
 */
const afterInstall = async (
  rules: PruneRules,
  ctx: BuildContext,
  before: Readonly<Set<string>>,
): Promise<string[]> => {
  const now = await filesIn(ctx.prefix);
  const added = [...now].filter((path) => !before.has(path));
  const { name } = ctx.component;
  const missing = missingIn(rules.kept, name, added);
  if (missing.length > NONE) {
    throw new RefusalError(
      `${name} installed none of ${missing.join(", ")}, which the ${rules.layer} layer keeps it for`,
    );
  }
  const { [name]: kept } = rules.kept;
  const shipped = (path: string): boolean => {
    if (kept) {
      return startsWithAny(path, kept);
    }
    return !startsWithAny(path, rules.unshipped);
  };
  await deleteAll(
    ctx.prefix,
    added.filter((path) => !shipped(path)),
  );
  return added.filter((path) => shipped(path));
};

/**
 * Deletes the build-only packages and files, relocates what is left, and returns the components
 * built.
 */
const pruneAndRelocate = async (
  rules: PruneRules,
  prefix: string,
  installed: Installed,
): Promise<string[]> => {
  const isUnpacked = (name: string, path: string): boolean =>
    rules.buildOnly.includes(name) || startsWithAny(path, rules.unpacked[name] ?? []);
  const entries = [...installed.entries()];
  await deleteAll(
    prefix,
    entries.flatMap(([name, paths]: readonly [string, readonly string[]]) =>
      paths.filter((path) => isUnpacked(name, path)),
    ),
  );
  await relocateAll(
    prefix,
    entries.flatMap(([name, paths]: readonly [string, readonly string[]]) =>
      paths.filter((path) => !isUnpacked(name, path)),
    ),
  );
  return [...installed.keys()];
};

/** The record one build of a layer keeps of what its components installed. */
export interface InstallTracker {
  /** Notes the files of the prefix before a component is built. */
  readonly beforeComponent: (ctx: BuildContext) => Promise<void>;
  /** Deletes what the component installed and the layer does not ship, and records the rest. */
  readonly afterComponent: (ctx: BuildContext) => Promise<void>;
  /** Readies the prefix for packing, and returns the components built. */
  readonly beforePack: (prefix: string) => Promise<string[]>;
}

/** A fresh record of what one build of a layer installs, pruned by the layer's rules. */
export const trackInstalls = (rules: PruneRules): InstallTracker => {
  let before: Readonly<Set<string>> = new Set();
  const installed = new Map<string, readonly string[]>();
  return {
    afterComponent: async (ctx): Promise<void> => {
      installed.set(ctx.component.name, await afterInstall(rules, ctx, before));
    },
    beforeComponent: async (ctx): Promise<void> => {
      before = await filesIn(ctx.prefix);
    },
    beforePack: async (prefix): Promise<string[]> => {
      const built = await pruneAndRelocate(rules, prefix, installed);
      return built;
    },
  };
};
