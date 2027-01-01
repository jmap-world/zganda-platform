// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildPath, LIBTOOL_ARCHIVE, findBuildPaths } from "./checks/relocatable";
import type { Component, LayerName } from "./pins";
import { type ExceptionScope, splitByExceptions } from "./checks/compiled-path-exceptions";
import { type LayerBuild, buildComponent, isWindowsBuild } from "./build-steps";
import { RefusalError, eachInOrder } from "./lib";
import { addedBinaries, checkLayerBinaries } from "./checks/layer-binaries";
import { realpath, rm } from "node:fs/promises";
import type { Finding } from "./checks/hardening";
import { PLATFORMS } from "./platform";
import type { PackContext } from "./layers/index";
import { findCompiledPaths } from "./checks/compiled-paths";
import { join } from "node:path/posix";
import { namesOf } from "./build-paths";
import process from "node:process";
import { refuseUnfoundLibraries } from "./checks/pkg-config-libs";
import { uncheckedPaths } from "./checks/build-time";
import { walkTree } from "./tree";

const NONE = 0;
const DRIVE = /^[A-Za-z]:/u;
const LETTER_START = 0;
const LETTER_END = 1;
const BACKSLASH = "\\";
const DOUBLED = 2;

/**
 * Deletes the libtool archives the build added: they hold absolute paths and nothing needs them.
 */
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
 * The needles `findBuildPaths` looks for: each directory the build used (the prefix, under every
 * spelling a recipe is given it, the work directory that holds every source and build tree, the
 * toolchain's and, on macOS, the SDK's), as given and as its real path, in each form a tool may
 * write it. The SDK is the one the variant's flags name: its path holds the version of Xcode that
 * built the layer, which a consumer need not have.
 */
const needlesOf = async (build: LayerBuild): Promise<string[]> => {
  const { built, flags, prefix, toolchain, work } = build;
  const dirs = [...namesOf(prefix), work];
  if (toolchain) {
    dirs.push(toolchain.root);
  }
  if (flags) {
    const { SDKROOT: sdk } = flags.env;
    if (typeof sdk === "string") {
      dirs.push(sdk);
    }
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
 * Refuses the strings of binaries that name a path of this machine, but for those the exceptions
 * list, which it names so that the log shows them. An exception that covers none of them is
 * refused too, so that the list does not outlive the binaries it was written for.
 */
const refuseCompiledPaths = (scope: ExceptionScope, found: readonly BuildPath[]): void => {
  const { layer } = scope;
  const { refused, tolerated, unused } = splitByExceptions(found, scope);
  for (const { file, needle } of tolerated) {
    process.stdout.write(
      `tolerated: ${file} holds ${needle}, which COMPILED_PATH_EXCEPTIONS lists with its reason\n`,
    );
  }
  refuseBuildPaths(layer, refused);
  if (unused.length > NONE) {
    const named = unused.map((entry) => `${entry.text} in ${entry.file}`).join("; ");
    throw new RefusalError(
      `layer \`${layer}\` built for ${scope.os} (${scope.kind}) holds no match for these compiled-path exceptions: ${named}; remove them from COMPILED_PATH_EXCEPTIONS`,
    );
  }
};

/** What the checks of a layer's binaries are given. */
interface Scan {
  readonly before: Readonly<Map<string, string>>;
  readonly needles: readonly string[];
}

/**
 * The executables and shared libraries the layer added, without its build-time-only files, which
 * come built from elsewhere.
 */
const oursOf = async (build: LayerBuild, layer: FinishedLayer, scan: Scan): Promise<string[]> => {
  const { built: variant, prefix } = build;
  if (!variant) {
    return [];
  }
  const unchecked = uncheckedPaths(layer.name, variant.platform, layer.components);
  const binaries = await addedBinaries(prefix, scan.before);
  return binaries.filter((path) => !unchecked.includes(path));
};

/**
 * Refuses an executable or shared library the build added that holds a path of this machine
 * outside its debug information or lacks a hardening property of its variant. A layer of every
 * platform compiles nothing and has none to check.
 */
const checkBinaries = async (
  build: LayerBuild,
  layer: FinishedLayer,
  scan: Scan,
): Promise<void> => {
  const { built: variant, prefix, toolchain } = build;
  if (variant && toolchain) {
    const { readobj } = toolchain;
    const ours = await oursOf(build, layer, scan);
    const { needles } = scan;
    refuseFindings(layer.name, await checkLayerBinaries(prefix, ours, { readobj, variant }));
    refuseCompiledPaths(
      {
        components: layer.components.map((component) => component.name),
        kind: variant.kind,
        layer: layer.name,
        os: PLATFORMS[variant.platform].os,
        prefix,
      },
      await findCompiledPaths(prefix, ours, { needles, readobj }),
    );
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
 * Deletes what nothing needs, runs the layer's last hook, and then refuses, on Windows, pkg-config
 * files that name libraries the prefix does not hold, paths of this machine, and binaries without
 * the variant's hardening. The checks come last, just before packing, so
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
  await refuseUnfoundLibraries(layer.name, prefix, build.built);
  refuseBuildPaths(layer.name, await findBuildPaths(prefix, needles, before));
  await checkBinaries(build, layer, { before, needles });
};
