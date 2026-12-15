// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type PlatformId, type Variant, variantById } from "./platform";
import type { LayerName } from "./layer-names";
import { RefusalError } from "./lib";

/**
 * A layer: whether one build serves a platform, a variant or every platform, and the layers it
 * is built on directly.
 */
export interface LayerSpec {
  readonly name: LayerName;
  readonly scope: "platform" | "variant" | "all";
  readonly below: readonly LayerName[];
}

/** The key of the layers built once for every platform. */
export const ALL_KEY = "all";

/**
 * The layers, in build order. `below` holds the direct edges only; `closureOf` follows them.
 * The host's Qt, `qt-tools-base` and `qt-tools-rest`, is built once per platform, from the
 * platform's release variant at its baseline level, since the tools it holds run on the build
 * machine and not in the product. It is two layers, and the variant's Qt three, `qt-base`,
 * `qt-declarative` and `qt-rest`, so that each fits a job's time limit on the slowest runner.
 */
export const LAYERS: readonly LayerSpec[] = [
  { below: [], name: "toolchain", scope: "platform" },
  { below: ["toolchain"], name: "base", scope: "variant" },
  { below: ["base"], name: "icu", scope: "variant" },
  { below: ["base"], name: "media", scope: "variant" },
  { below: ["toolchain", "base", "icu"], name: "qt-tools-base", scope: "platform" },
  { below: ["qt-tools-base"], name: "qt-tools-rest", scope: "platform" },
  { below: ["icu", "qt-tools-rest"], name: "qt-base", scope: "variant" },
  { below: ["qt-base"], name: "qt-declarative", scope: "variant" },
  { below: ["media", "qt-declarative"], name: "qt-rest", scope: "variant" },
  { below: ["qt-rest"], name: "qtpdf", scope: "variant" },
  { below: ["qt-rest"], name: "kde", scope: "variant" },
  { below: [], name: "fonts", scope: "all" },
  { below: [], name: "dictionaries", scope: "all" },
];

/** The layer named so. */
export const layerNamed = (name: LayerName): LayerSpec => {
  const found = LAYERS.find((layer) => layer.name === name);
  if (!found) {
    throw new Error(`layer \`${name}\` is a LayerName but has no entry in LAYERS`);
  }
  return found;
};

/** The release variant at the platform's baseline level: the one a platform-scope layer uses. */
export const baselineOf = (platform: PlatformId): Variant =>
  variantById(`${platform}-release-${PLATFORMS[platform].baseline}`);

/**
 * The variant a layer is built as for a variant: the platform's baseline release for a
 * platform-scope layer, and the variant itself for a variant-scope one. A layer of every platform
 * is built as no variant, and is refused here.
 */
export const builtAs = (layer: LayerSpec, variant?: Variant): Variant => {
  if (layer.scope === "all" || !variant) {
    throw new RefusalError(
      `layer \`${layer.name}\` is built per ${layer.scope}: name a variant if it is built per platform or variant, and none if it is built for all`,
    );
  }
  if (layer.scope === "platform") {
    return baselineOf(variant.platform);
  }
  return variant;
};

/**
 * The key a layer's build is stored under: the platform id, the variant id, or `all`. A layer of
 * every platform takes the same key whatever variant is given.
 */
export const layerKey = (layer: LayerSpec, variant?: Variant): string => {
  if (layer.scope === "all") {
    return ALL_KEY;
  }
  const built = builtAs(layer, variant);
  if (layer.scope === "platform") {
    return built.platform;
  }
  return built.id;
};

/** Every layer beneath one, directly or not, in build order. */
export const closureOf = (name: LayerName): LayerName[] => {
  const found = new Set<LayerName>();
  const visit = (current: LayerName): void => {
    for (const lower of layerNamed(current).below) {
      if (!found.has(lower)) {
        found.add(lower);
        visit(lower);
      }
    }
  };
  visit(name);
  return LAYERS.map((layer) => layer.name).filter((layer) => found.has(layer));
};

/** The layers built once for every platform that a variant holds: dictionaries on Linux only. */
const sharedOf = (variant: Variant): LayerName[] => {
  if (PLATFORMS[variant.platform].os === "linux") {
    return ["fonts", "dictionaries"];
  }
  return ["fonts"];
};

/** Every layer a variant is made of, with its key, in build order. */
export const layersOfVariant = (
  variant: Variant,
): { readonly layer: LayerName; readonly key: string }[] => {
  const shared = sharedOf(variant);
  return LAYERS.filter((layer) => layer.scope !== "all" || shared.includes(layer.name)).map(
    (layer) => ({ key: layerKey(layer, variant), layer: layer.name }),
  );
};
