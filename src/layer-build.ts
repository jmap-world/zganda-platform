// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Environment, LayerName } from "./pins";
import { HOOKS, type LayerHook } from "./layers/index";
import type { PlatformId, Variant } from "./platform";
import { type Toolchain, flagsFor } from "./flags";
import { pythonOf, sdkOf } from "./host-checks";
import type { LayerBuild } from "./build-steps";
import type { LayerSpec } from "./layers";
import { availableParallelism } from "node:os";
import { toolchainOf } from "./toolchain";

/** What a layer's shared build settings are made from. */
export interface LayerBuildRequest {
  readonly layer: LayerSpec;
  readonly repoRoot: string;
  /** The prefix that holds the layers below, and that the build installs into. */
  readonly deps: string;
  readonly work: string;
  readonly cache: string;
  /** The toolchain layer's programs; by default, those in `deps`. */
  readonly toolchain?: Toolchain;
}

/** What a layer's build settings read of the build machine. */
export interface LayerBuildHost {
  /** The SDK a build for `platform` compiles against, where the system has one. */
  readonly sdkOf: (platform: PlatformId) => Promise<Readonly<{ sdk?: string }>>;
  /** The Python a build for `platform` gives CMake, where it gives one. */
  readonly pythonOf: (platform: PlatformId) => Readonly<{ python?: string }>;
}

/** The hooks of one build of a layer: none for a layer without any. */
const hooksOf = (name: LayerName): LayerHook => {
  const { [name]: made } = HOOKS;
  if (made) {
    return made();
  }
  return {};
};

/**
 * `layerBuildOf`, with what it reads of the build machine. Every layer of a variant gets the same
 * compilers and flags: those of the toolchain layer and the variant.
 */
export const layerBuildWith =
  (host: Readonly<LayerBuildHost>) =>
  async (request: LayerBuildRequest, env: Environment, built?: Variant): Promise<LayerBuild> => {
    const shared = {
      cache: request.cache,
      epoch: env.sourceDateEpoch,
      hook: hooksOf(request.layer.name),
      jobs: availableParallelism(),
      layer: request.layer.name,
      prefix: request.deps,
      repoRoot: request.repoRoot,
      work: request.work,
    };
    if (!built) {
      return shared;
    }
    const toolchain = request.toolchain ?? toolchainOf(request.deps, built.platform);
    const context = { buildRoot: request.work, epoch: env.sourceDateEpoch, prefix: request.deps };
    const sdk = await host.sdkOf(built.platform);
    const flags = flagsFor(built, toolchain, Object.assign(context, sdk));
    return Object.assign(shared, { built, flags, toolchain }, host.pythonOf(built.platform));
  };

/** The layer's shared build settings: its flags and compilers, where it has a variant. */
export const layerBuildOf = layerBuildWith({ pythonOf, sdkOf });
