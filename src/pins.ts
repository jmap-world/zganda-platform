// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, ENABLED_KINDS, PLATFORM_IDS } from "./components";
import { PLATFORMS, type PlatformId, type Variant } from "./platform";
import type { LayerName } from "./layer-names";

export {
  type BuildSystem,
  type Component,
  type OptionScope,
  type Patch,
  readPins,
} from "./components";
export { type Asset, type AssetKey, type Source, expandUrl, sourceOf } from "./sources";
export {
  type AptJob,
  type AptPackage,
  type BuildTools,
  type Environment,
  type Schema,
  type Tool,
  readEnvironment,
} from "./environment";
export { CONTAINER_LAYERS, LAYER_NAMES, type LayerName } from "./layer-names";

/** The components of one layer that are built on one platform, in table order. */
export const componentsOf = (
  layer: LayerName,
  platform: PlatformId,
  all: readonly Component[],
): Component[] =>
  all.filter(
    (entry) => entry.layers.includes(layer) && (entry.platforms ?? PLATFORM_IDS).includes(platform),
  );

/**
 * A component's options for a variant: the common ones, then one `--enable-<kind>=a,b` for each
 * kind of `enable`, after a `--disable-everything` among the common ones; then the operating
 * system's, the kind's and the platform's, so that the more specific can override the more general.
 */
export const optionsFor = (entry: Component, variant: Variant): string[] => {
  const { os } = PLATFORMS[variant.platform];
  const { enable = {}, options, optionsBy } = entry;
  return [
    ...options,
    ...ENABLED_KINDS.filter((kind) => kind in enable).map(
      (kind) => `--enable-${kind}=${(enable[kind] ?? []).join(",")}`,
    ),
    ...(optionsBy[os] ?? []),
    ...(optionsBy[variant.kind] ?? []),
    ...(optionsBy[variant.platform] ?? []),
  ];
};
