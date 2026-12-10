// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildPath, LIBTOOL_ARCHIVE, findBuildPaths } from "./checks/relocatable";
import type { Component, LayerName } from "./pins";
import { type LayerBuild, buildComponent, isWindowsBuild } from "./build-steps";
import { RefusalError, eachInOrder } from "./lib";
import { findFortified, refuseFortified } from "./checks/fortified";
import { realpath, rm } from "node:fs/promises";
import type { Finding } from "./checks/hardening";
import type { PackContext } from "./layers/index";
import { checkLayerBinaries } from "./checks/layer-binaries";
import { join } from "node:path/posix";
import { uncheckedPaths } from "./checks/build-time";
import { walkTree } from "./tree";

const NONE = 0;
const DRIVE = /^[A-Za-z]:/u;
const LETTER_START = 0;
const LETTER_END = 1;
const BACKSLASH = "\\";
const DOUBLED = 2;

/** Deletes the libtool archives the build added: they hold absolute paths and nothing needs them. */
const deleteLibtoolArchives = async (
  prefix: string,
  before: Readonly<Map<string, string>>,
): Promise<void> => {
  const entries = await walkTree(prefix);
  const added = entries.filter(
    ({ kind, path }) => kind === "file" && path.endsWith(LIBTOOL_ARCHIVE) && !before.has(path),
  );
  await Promise.all(
    added.map(async ({ path }) => {
      await rm(join(prefix, path));
    }),
  );
};

/** A path with the drive letter, if it has one, in upper and in lower case. */
const driveCases = (path: string): string[] => {
  if (!DRIVE.test(path)) {
    return [path];
  }
  const letter = path.slice(LETTER_START, LETTER_END);
  const rest = path.slice(LETTER_END);
  return [`${letter.toUpperCase()}${rest}`, `${letter.toLowerCase()}${rest}`];
};

/** Every form in which a build may write one directory into a file. */
const formsOf = async (dir: string, windows: boolean): Promise<string[]> => {
  const real = await realpath(dir).catch(() => dir);
  const slashed = [dir, real].map((path) => path.replaceAll("\\", "/"));
  if (!windows) {
    return slashed;
  }
  return slashed
    .flatMap((path) => [
      path,
      path.replaceAll("/", BACKSLASH),
      path.replaceAll("/", BACKSLASH.repeat(DOUBLED)),
    ])
    .flatMap((path) => driveCases(path));
};

/**
 * The needles `findBuildPaths` looks for: each directory the build used (the prefix, the work
 * directory that holds every source and build tree, and the toolchain's), as given and as its
 * real path, in each form a tool may write it.
 */
const needlesOf = async (build: LayerBuild): Promise<string[]> => {
  const { built, prefix, toolchain, work } = build;
  const dirs = [prefix, work];
  if (toolchain) {
    dirs.push(toolchain.root);
  }
  const forms = await Promise.all(
    dirs.map(async (dir) => {
      const found = await formsOf(dir, isWindowsBuild(built));
      return found;
    }),
  );
  return [...new Set(forms.flat())].toSorted();
};

const refuseBuildPaths = (layer: LayerName, found: readonly BuildPath[]): void => {
  if (found.length > NONE) {
    const named = found.map((entry) => `${entry.file} (${entry.needle})`).join(", ");
    throw new RefusalError(
      `layer \`${layer}\` names paths of this machine, which no consumer has: ${named}`,
    );
  }
};

const refuseFindings = (layer: LayerName, found: readonly Finding[]): void => {
  if (found.length > NONE) {
    const named = found.map((entry) => `${entry.file} (${entry.missing})`).join(", ");
    throw new RefusalError(
      `layer \`${layer}\` holds binaries without the variant's hardening: ${named}`,
    );
  }
};

/** The layer `finish` packs: its name, and the components it was built from. */
export interface FinishedLayer {
  readonly name: LayerName;
  readonly components: readonly Component[];
}

/**
 * Refuses an executable or shared library the build added that lacks a hardening property of its
 * variant, and in an AddressSanitizer variant any archive or binary with fortified code. A layer
 * of every platform compiles nothing and has none to check.
 */
const checkBinaries = async (
  build: LayerBuild,
  layer: FinishedLayer,
  before: Readonly<Map<string, string>>,
): Promise<void> => {
  const { built: variant, prefix, toolchain } = build;
  if (variant && toolchain) {
    const found = await checkLayerBinaries(prefix, before, {
      readobj: toolchain.readobj,
      unchecked: uncheckedPaths(layer.name, variant.platform, layer.components),
      variant,
    });
    refuseFindings(layer.name, found);
    if (variant.kind === "asan") {
      refuseFortified(layer.name, await findFortified(prefix, before, toolchain.nm));
    }
  }
};

/** What the layer's last hook sees: the prefix, and the variant's flags and toolchain. */
const packContextOf = (build: LayerBuild): PackContext => {
  const { built: variant, flags, prefix, toolchain } = build;
  if (variant && flags && toolchain) {
    return { flags, prefix, toolchain, variant };
  }
  return { prefix };
};

/** Builds every component into the prefix, one after another, each on what the ones before left. */
export const buildAll = async (
  build: LayerBuild,
  components: readonly Component[],
): Promise<void> => {
  await eachInOrder(components, async (entry) => {
    await buildComponent(build, entry);
  });
};

/**
 * Deletes what nothing needs, runs the layer's last hook, and then refuses paths of this machine
 * and binaries without the variant's hardening. The checks come last, just before packing, so
 * that what the hook adds is checked as well.
 */
export const finish = async (
  build: LayerBuild,
  layer: FinishedLayer,
  before: Readonly<Map<string, string>>,
): Promise<void> => {
  const { prefix } = build;
  await deleteLibtoolArchives(prefix, before);
  const needles = await needlesOf(build);
  const { beforePack } = build.hook;
  if (beforePack) {
    await beforePack(packContextOf(build));
  }
  refuseBuildPaths(layer.name, await findBuildPaths(prefix, needles, before));
  await checkBinaries(build, layer, before);
};
