// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type AssetKey,
  type Component,
  type LayerName,
  type Patch,
  componentsOf,
  optionsFor,
  sourceOf,
} from "./pins";
import { type BuildContext, type FlagsView, type Step, prefixFor, recipeOf } from "./recipes";
import type { LayerHook, PrepareContext } from "./layers/index";
import { PLATFORMS, type Variant } from "./platform";
import { applyPatches, fetchSource, unpackSource } from "./fetch";
import { dirname, join } from "node:path/posix";
import { eachInOrder, run } from "./lib";
import { mkdir, rm, statfs } from "node:fs/promises";
import type { LayerSpec } from "./layers";
import type { Toolchain } from "./flags";
import { bannerOf } from "./build-inputs";
import { file } from "bun";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { pythonIn } from "./host-checks";
import { respellPcFiles } from "./layers/base-relocate";

/** What every component of one layer's build shares. */
export interface LayerBuild {
  readonly layer: LayerName;
  /** The variant the layer is built as; absent for a layer of every platform. */
  readonly built?: Variant;
  readonly flags?: FlagsView;
  readonly toolchain?: Toolchain;
  readonly prefix: string;
  readonly work: string;
  readonly cache: string;
  readonly repoRoot: string;
  readonly epoch: number;
  readonly jobs: number;
  readonly hook: LayerHook;
  /** The Python of mise.toml, by absolute path, which a macOS layer's CMake builds run. */
  readonly python?: string;
}

const LINE_BREAK = /\r?\n/u;
const VERSION_LINE = /[Vv]ersion/u;

/** Whether a layer is built for a Windows variant. */
export const isWindowsBuild = (built?: Variant): boolean => {
  if (!built) {
    return false;
  }
  return PLATFORMS[built.platform].os === "windows";
};

/** The asset a layer's components are downloaded as: the platform's, or the source. */
export const assetKeyOf = (built?: Variant): AssetKey => {
  if (!built) {
    return "source";
  }
  return built.platform;
};

/** What a layer's record says of one component it built. */
export interface ComponentRecord {
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
  readonly options: readonly string[];
  readonly patches: readonly Patch[];
}

/** What the record says of each component: its options are the variant's, where it has one. */
export const componentRecords = (
  components: readonly Component[],
  built?: Variant,
): ComponentRecord[] =>
  components.map((entry) => {
    const record = {
      name: entry.name,
      options: [...entry.options],
      patches: entry.patches,
      sha256: sourceOf(entry, assetKeyOf(built)).sha256,
      version: entry.version,
    };
    if (built) {
      record.options = optionsFor(entry, built);
    }
    return record;
  });

/** What a compiler prints about itself: `--version` for clang, the banner for MSVC's `cl`. */
const printedBy = async (compiler: string, windows: boolean): Promise<string> => {
  if (windows) {
    const banner = await bannerOf(compiler);
    return banner;
  }
  const printed = await run([compiler, "--version"]);
  return printed;
};

/** The line of what a compiler prints that names its version. */
const versionOf = async (compiler: string, windows: boolean): Promise<string> => {
  const printed = await printedBy(compiler, windows);
  const lines = printed.split(LINE_BREAK).map((line) => line.trim());
  const [first = ""] = lines;
  return lines.find((line) => VERSION_LINE.test(line)) ?? first;
};

/** The compilers a layer was built with, each as the version it reports. */
export const compilersOf = async (build: LayerBuild): Promise<Record<string, string>> => {
  const { built, toolchain } = build;
  if (!toolchain) {
    return {};
  }
  const windows = isWindowsBuild(built);
  const [cc, cxx] = await Promise.all([
    versionOf(toolchain.cc, windows),
    versionOf(toolchain.cxx, windows),
  ]);
  return { cc, cxx };
};

/** The context a recipe and the hooks see for one component. */
const contextOf = (
  build: LayerBuild,
  component: Component,
  dirs: Readonly<{ source: string; build: string }>,
): BuildContext => {
  const shared = {
    build: dirs.build,
    cache: build.cache,
    component,
    epoch: build.epoch,
    jobs: build.jobs,
    layer: build.layer,
    prefix: prefixFor(component.build, build.prefix),
    repoRoot: build.repoRoot,
    source: dirs.source,
  };
  const { built: variant, flags, toolchain } = build;
  if (variant && flags && toolchain) {
    return Object.assign(shared, { flags, toolchain, variant }, pythonIn(build));
  }
  return shared;
};

const LOG_LINES = 200;
const NONE = 0;

/** The last `lines` lines of a log. */
export const logTail = (text: string, lines: number = LOG_LINES): string => {
  const all = text.trimEnd().split("\n");
  return `${all.slice(Math.max(all.length - lines, NONE)).join("\n")}\n`;
};

/** Writes text to the standard error, where a failed command's own output went. */
const showOnStderr = (text: string): void => {
  process.stderr.write(text);
};

/**
 * Runs one step. When it fails and names a log, the end of that log is shown before the failure:
 * a job that fails keeps no files, and some commands, such as FFmpeg's `configure`, write why
 * they failed only to their log.
 */
export const runStep = async (
  step: Step,
  show: (text: string) => void = showOnStderr,
): Promise<void> => {
  try {
    await run(step.cmd, { cwd: step.cwd, env: step.env, showOutput: true });
  } catch (error) {
    if (typeof step.log === "string") {
      const log = file(step.log);
      if (await log.exists()) {
        show(`the end of ${step.log}:\n${logTail(await log.text())}`);
      }
    }
    throw error;
  }
};

/** Runs the steps of a recipe one after another, each on what the one before it left. */
const runSteps = async (steps: readonly Step[]): Promise<void> => {
  await eachInOrder(steps, async (step) => {
    await runStep(step);
  });
};

/** What the layer's check of a source sees: the cache, and the variant if the layer has one. */
const prepareContextOf = (cache: string, built?: Variant): PrepareContext => {
  if (built) {
    return { cache, variant: built };
  }
  return { cache };
};

/**
 * Runs the layer's check of a component's source, then unpacks and patches the source, and makes
 * its empty build tree: what an earlier build, such as a failed hand build, left in the tree
 * is deleted, and nothing else of the work directory.
 */
const prepare = async (build: LayerBuild, component: Component): Promise<BuildContext> => {
  const { built, cache, hook, repoRoot, work } = build;
  if (hook.beforePrepare) {
    await hook.beforePrepare(component, prepareContextOf(cache, built));
  }
  const archive = await fetchSource(component, assetKeyOf(built), cache);
  const source = await unpackSource(archive, join(work, component.name, "source"));
  await applyPatches(component, source, repoRoot);
  const tree = join(work, component.name, "build");
  await rm(tree, { force: true, recursive: true });
  await mkdir(tree, { recursive: true });
  return contextOf(build, component, { build: tree, source });
};

const MIB = 1_048_576;
const MS_PER_S = 1000;

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * The space left on the file system that holds `path`, in MiB. A path not made yet is on the file
 * system of the nearest directory above it that exists.
 */
const mibLeft = async (path: string): Promise<number> => {
  try {
    const { bavail, bsize } = await statfs(path);
    return Math.floor((bavail * bsize) / MIB);
  } catch (error) {
    const above = dirname(path);
    if (!isMissing(error) || above === path) {
      throw error;
    }
    return mibLeft(above);
  }
};

/**
 * Runs `work`, the build of one component, and then says how long it took and how much disk it
 * used: its trees are largest when it ends, just before they are deleted, so this is what a
 * runner must hold for it.
 */
const measured = async (
  build: LayerBuild,
  component: Component,
  work: () => Promise<void>,
): Promise<void> => {
  const started = performance.now();
  const leftBefore = await mibLeft(build.prefix);
  await work();
  const left = await mibLeft(build.prefix);
  const seconds = Math.round((performance.now() - started) / MS_PER_S);
  const used = Math.max(leftBefore - left, NONE);
  process.stdout.write(
    `built ${component.name} in ${seconds} s, using ${used} MiB of disk, with ${left} MiB left\n`,
  );
};

/**
 * Fetches, unpacks, patches, builds and installs one component into the prefix, with the layer's
 * check of its source before it is unpacked and its hooks around the recipe, then deletes its
 * source and build trees, which a large layer has no room to keep. A component given the prefix
 * by another name has its pkg-config files rewritten to the layer's name for it straight away,
 * before any later component of the layer reads them.
 */
export const buildComponent = async (build: LayerBuild, component: Component): Promise<void> => {
  const recipe = recipeOf(component);
  const { afterComponent, beforeComponent } = build.hook;
  await measured(build, component, async () => {
    const ctx = await prepare(build, component);
    if (beforeComponent) {
      await beforeComponent(ctx);
    }
    await runSteps(recipe(ctx));
    if (ctx.prefix !== build.prefix) {
      await respellPcFiles(build.prefix, build.prefix);
    }
    if (afterComponent) {
      await afterComponent(ctx);
    }
  });
  await rm(join(build.work, component.name), { force: true, recursive: true });
};

/** The components of a layer: those built on the platform, or all of them for every platform. */
export const layerComponents = (
  layer: LayerSpec,
  pins: readonly Component[],
  built?: Variant,
): Component[] => {
  if (!built) {
    return pins.filter((entry) => entry.layers.includes(layer.name));
  }
  return componentsOf(layer.name, built.platform, pins);
};
