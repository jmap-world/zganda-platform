// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, FlagsView } from "../recipes";
import type { Component, LayerName } from "../pins";
import { qtHook, qtToolsBaseHook, qtToolsRestHook } from "./qt";
import { TOOLCHAIN_HOOK } from "./toolchain";
import type { Toolchain } from "../flags";
import type { Variant } from "../platform";
import { baseHook } from "./base";
import { icuHook } from "./icu";
import { kdeHook } from "./kde";
import { mediaHook } from "./media";
import { qtPdfHook } from "./qtpdf";

/** What a layer's prefix is packed from, after its components are built. */
export interface PackContext {
  readonly prefix: string;
  readonly variant?: Variant;
  readonly flags?: FlagsView;
  readonly toolchain?: Toolchain;
}

/** Where a component is about to be fetched from and built for, before anything reads it. */
export interface PrepareContext {
  /** The variant the layer is built as; absent for a layer of every platform. */
  readonly variant?: Variant;
  readonly cache: string;
}

/** The work a layer does around its recipes, which no build system does for it. */
export interface LayerHook {
  /**
   * Runs before a component's source is fetched from the cache and unpacked: a check that must
   * pass before anything reads the archive.
   */
  readonly beforePrepare?: (component: Component, ctx: PrepareContext) => Promise<void>;
  /** Runs once a component's source is unpacked and patched, before anything is configured. */
  readonly beforeComponent?: (ctx: BuildContext) => Promise<void>;
  /** Runs once a component is installed, while its build tree still exists. */
  readonly afterComponent?: (ctx: BuildContext) => Promise<void>;
  /**
   * Runs once every component is installed, before the layer is checked for paths of this
   * machine and unhardened binaries, and packed: what it adds is checked too.
   */
  readonly beforePack?: (ctx: PackContext) => Promise<void>;
}

/**
 * The hooks of each layer that has any, made afresh for each build: what a layer's hooks remember
 * between its components belongs to that build alone.
 */
export const HOOKS: Readonly<Partial<Record<LayerName, () => LayerHook>>> = {
  base: baseHook,
  icu: icuHook,
  kde: kdeHook,
  media: mediaHook,
  "qt-base": () => qtHook("qt-base"),
  "qt-declarative": () => qtHook("qt-declarative"),
  "qt-rest": () => qtHook("qt-rest"),
  "qt-tools-base": qtToolsBaseHook,
  "qt-tools-rest": qtToolsRestHook,
  qtpdf: qtPdfHook,
  toolchain: () => TOOLCHAIN_HOOK,
};
