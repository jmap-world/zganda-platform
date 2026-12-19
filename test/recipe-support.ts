// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, FlagsView } from "../src/recipes";
import { type Toolchain, flagsFor } from "../src/flags";
import { ALPHA } from "./component-fixture";
import type { Component } from "../src/pins";
import type { Variant } from "../src/platform";

export const EPOCH = 1_767_225_600;
export const JOBS = 6;
export const PREFIX = "/deps";
export const PYTHON = "/tools/python/bin/python3";

export const TOOLCHAIN: Toolchain = {
  ar: "/deps/bin/llvm-ar",
  cc: "/deps/bin/clang",
  cxx: "/deps/bin/clang++",
  nm: "/deps/bin/llvm-nm",
  ranlib: "/deps/bin/llvm-ranlib",
  readobj: "/deps/bin/llvm-readobj",
  root: PREFIX,
};

export const flagsOf = (variant: Variant): FlagsView =>
  flagsFor(variant, TOOLCHAIN, { buildRoot: "/work", epoch: EPOCH, prefix: PREFIX, sdk: "/sdk" });

/** A context of a layer built for every platform, which has no variant, flags or toolchain. */
export const BARE: BuildContext = {
  build: "/work/alpha/build",
  cache: "/cache",
  component: ALPHA,
  epoch: EPOCH,
  jobs: JOBS,
  layer: "base",
  prefix: PREFIX,
  repoRoot: "/repo",
  source: "/work/alpha/source",
};

/** The context of a component, by default `alpha`, built for a variant. */
export const contextOf = (variant: Variant, component: Component = ALPHA): BuildContext => {
  const { build, cache, epoch, jobs, prefix, repoRoot, source } = BARE;
  const [layer = "base"] = component.layers;
  const flags = flagsOf(variant);
  return {
    build,
    cache,
    component,
    epoch,
    flags,
    jobs,
    layer,
    prefix,
    python: PYTHON,
    repoRoot,
    source,
    toolchain: TOOLCHAIN,
    variant,
  };
};
