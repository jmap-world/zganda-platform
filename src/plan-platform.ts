// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LAYERS, baselineOf, closureOf, layerKey, layerNamed, layersOfVariant } from "./layers";
import { PLATFORMS, type PlatformId, type Variant, variantsOf } from "./platform";
import type { Below } from "./below";
import type { Component } from "./pins";
import type { LayerName } from "./layer-names";
import { RefusalError } from "./lib";

/**
 * What one platform's workflow builds, or what the shared workflow builds of the layers of every
 * platform: each layer at the identity computed for it, where it runs, what it unpacks first and
 * whether it is stored already.
 */

/** One layer job: one layer, built for one key on one runner. */
export interface PlanEntry {
  readonly layer: LayerName;
  readonly key: string;
  /** The variant `build.ts` is given; absent for a layer of every platform. */
  readonly variant?: string;
  readonly runner: string;
  /** The image a Linux job runs in, by digest; absent on the other systems. */
  readonly container?: string;
  readonly identity: string;
  /**
   * Every layer the build unpacks first, directly beneath or not, in build order. Whether each is
   * stored is not said: the job looks for it when it runs, since another job may store it after
   * the plan was made.
   */
  readonly below: readonly Below[];
  /** False when a layer of this identity is stored already, and is reused. */
  readonly build: boolean;
}

/** One variant's chain: its own layers, and every layer its smoke test unpacks. */
export interface VariantPlan {
  readonly variant: string;
  readonly runner: string;
  /** The image a Linux job runs in, by digest; absent on the other systems. */
  readonly container?: string;
  /** The layers built for this variant alone, in build order. */
  readonly layers: readonly PlanEntry[];
  /** Every layer the variant is made of, in build order. */
  readonly smoke: readonly Below[];
}

/** The jobs of one platform: its host tools, the data its variants hold, and each variant. */
export interface PlatformPlan {
  readonly platform: PlatformId;
  /** The layers that run on the build machine, in build order. */
  readonly tools: readonly PlanEntry[];
  /** The layers of every platform that the planned variants hold. */
  readonly data: readonly PlanEntry[];
  readonly variants: readonly VariantPlan[];
}

/** The variants to plan: `all` of the platform's, `none`, or one by its id. */
export type VariantChoice = string;

/** Where Linux jobs run, and the layers the plan leaves out. */
export interface Placement {
  /** The image every Linux job runs in, by digest. */
  readonly container: string;
  /** The layers the plan leaves out, which `layersLeftOut` names. */
  readonly leftOut: readonly LayerName[];
}

/** Says whether a layer is stored at its identity already, so that it need not be built. */
export type Stored = (layer: Below) => boolean;

/** What a platform is planned from. */
export interface PlanSources {
  /** `<layer>@<key>` → identity, as `allIdentities` computes them. */
  readonly identities: Readonly<Map<string, string>>;
  readonly stored: Stored;
  readonly placement: Readonly<Placement>;
}

/**
 * The runner of the layers of every platform outside a Linux platform's plan. They run outside
 * any container: they only unpack and copy files, and their identity holds no environment.
 */
const SHARED_RUNNER = PLATFORMS["linux-arm64"].runner;
const NONE = 0;
/** The layers a platform's host tools are made of, in build order. */
const TOOLS: readonly LayerName[] = ["toolchain", "base", "icu", "qt-tools-base", "qt-tools-rest"];
/** The layers built for each variant alone. */
const VARIANT_LAYERS: readonly LayerName[] = LAYERS.filter(
  (layer) => layer.scope === "variant",
).map((layer) => layer.name);

/**
 * The layers that cannot be built yet: those with no pinned component, and every layer built on
 * one of them. A layer with nothing to install is refused by its build, and a layer above a
 * missing one has nothing to unpack, so neither gets a job.
 */
export const layersLeftOut = (pins: readonly Pick<Component, "layers">[]): LayerName[] => {
  const pinned = new Set(pins.flatMap((entry) => entry.layers));
  const empty = new Set(
    LAYERS.filter((layer) => !pinned.has(layer.name)).map((layer) => layer.name),
  );
  return LAYERS.filter(
    (layer) => empty.has(layer.name) || closureOf(layer.name).some((lower) => empty.has(lower)),
  ).map((layer) => layer.name);
};

/** Where a group of jobs runs: a runner, and on Linux an image. */
interface Place {
  readonly runner: string;
  readonly container?: string;
}

/** What every entry of one group of jobs is made from. */
interface Context extends Place {
  readonly identities: Readonly<Map<string, string>>;
  readonly stored: Stored;
  readonly leftOut: readonly LayerName[];
}

/** The identity `allIdentities` computed for `<layer>@<key>`. */
const identityAt = (identities: Readonly<Map<string, string>>, key: string): string => {
  const found = identities.get(key);
  if (typeof found !== "string") {
    throw new TypeError(`${key} has no identity: pass every identity allIdentities returns`);
  }
  return found;
};

/** A layer, keyed for a variant or, for a layer of every platform, for none, with its identity. */
const belowOf = (
  name: LayerName,
  identities: Readonly<Map<string, string>>,
  variant?: Variant,
): Below => {
  const key = layerKey(layerNamed(name), variant);
  return { identity: identityAt(identities, `${name}@${key}`), key, layer: name };
};

/** The place of a group of jobs, as the fields every job of the group carries. */
const placeOf = (context: Readonly<Context>): Place => {
  if (typeof context.container === "string") {
    return { container: context.container, runner: context.runner };
  }
  return { runner: context.runner };
};

/** The entry of one layer, built as a variant or, for a layer of every platform, as none. */
const entryOf = (name: LayerName, context: Readonly<Context>, variant?: Variant): PlanEntry => {
  const layer = belowOf(name, context.identities, variant);
  const below = closureOf(name).map((lower) => belowOf(lower, context.identities, variant));
  const entry = Object.assign(placeOf(context), layer, { below, build: !context.stored(layer) });
  if (!variant || layerNamed(name).scope === "all") {
    return entry;
  }
  return Object.assign(entry, { variant: variant.id });
};

/** The entries of the named layers that the plan does not leave out, in build order. */
const entriesOf = (
  names: readonly LayerName[],
  context: Readonly<Context>,
  variant?: Variant,
): PlanEntry[] =>
  names
    .filter((name) => !context.leftOut.includes(name))
    .map((name) => entryOf(name, context, variant));

/** The variants a choice names on a platform, or a refusal naming the platform's variants. */
const chosen = (platform: PlatformId, choice: VariantChoice): Variant[] => {
  const variants = variantsOf(platform);
  if (choice === "all") {
    return variants;
  }
  if (choice === "none") {
    return [];
  }
  const found = variants.filter((variant) => variant.id === choice);
  if (found.length === NONE) {
    const valid = ["all", "none", ...variants.map((variant) => variant.id)].join(", ");
    throw new RefusalError(`${platform} has no variant \`${choice}\`: use one of ${valid}`);
  }
  return found;
};

/** One variant's chain, and every layer its smoke test unpacks. */
const variantPlanOf = (variant: Variant, context: Readonly<Context>): VariantPlan =>
  Object.assign(placeOf(context), {
    layers: entriesOf(VARIANT_LAYERS, context, variant),
    smoke: layersOfVariant(variant).map(({ layer }) => belowOf(layer, context.identities, variant)),
    variant: variant.id,
  });

/**
 * Whether a variant holds no layer the plan leaves out. A variant missing a layer can be neither
 * smoke tested nor released, so it is not planned at all.
 */
const isComplete = (variant: Variant, leftOut: readonly LayerName[]): boolean =>
  layersOfVariant(variant).every(({ layer }) => !leftOut.includes(layer));

/**
 * The chosen variants that can be planned. When `all` is chosen, a variant holding a left-out
 * layer is passed over; one chosen by name is refused instead, since an empty plan would hide
 * why nothing was built.
 */
const plannable = (
  platform: PlatformId,
  choice: VariantChoice,
  leftOut: readonly LayerName[],
): Variant[] => {
  const variants = chosen(platform, choice);
  if (choice === "all") {
    return variants.filter((variant) => isComplete(variant, leftOut));
  }
  for (const variant of variants) {
    const missing = layersOfVariant(variant)
      .map(({ layer }) => layer)
      .filter((layer) => leftOut.includes(layer));
    if (missing.length > NONE) {
      throw new RefusalError(
        `${variant.id} holds layers the plan leaves out, so it cannot be planned: ${missing.join(", ")}`,
      );
    }
  }
  return variants;
};

/** The layers of every platform that any of the variants holds, in build order. */
const dataOf = (variants: readonly Variant[]): LayerName[] => {
  const held = new Set(
    variants.flatMap((variant) => layersOfVariant(variant)).map(({ layer }) => layer),
  );
  return LAYERS.filter((layer) => layer.scope === "all" && held.has(layer.name)).map(
    (layer) => layer.name,
  );
};

/** Where a platform's jobs run: on its runner, and on Linux in the image. */
const platformPlace = (platform: PlatformId, placement: Readonly<Placement>): Place => {
  const { os, runner } = PLATFORMS[platform];
  if (os === "linux") {
    return { container: placement.container, runner };
  }
  return { runner };
};

/**
 * Where every platform's data layers run: on the runner `planData` uses, outside any container.
 * A data layer only unpacks and copies files, installs no apt package, and its identity holds
 * nothing of the platform.
 */
const dataPlace = (): Place => ({ runner: SHARED_RUNNER });

/**
 * The jobs of one platform: its host tools, built as its baseline release variant; the chosen
 * variants' chains; and the layers of every platform those variants hold, which a platform builds
 * itself when they are missing. A layer in the placement's `leftOut` appears nowhere, nor does a
 * variant that holds one, which is refused when chosen by name; `stored` says which layers are
 * reused rather than built.
 */
export const planPlatform = (
  platform: PlatformId,
  choice: VariantChoice,
  sources: Readonly<PlanSources>,
): PlatformPlan => {
  const { identities, placement, stored } = sources;
  const variants = plannable(platform, choice, placement.leftOut);
  const shared = { identities, leftOut: placement.leftOut, stored };
  const context = Object.assign(platformPlace(platform, placement), shared);
  return {
    data: entriesOf(dataOf(variants), Object.assign(dataPlace(), shared)),
    platform,
    tools: entriesOf(TOOLS, context, baselineOf(platform)),
    variants: variants.map((variant) => variantPlanOf(variant, context)),
  };
};

/** The layers of every platform, planned on their own, outside any container. */
export const planData = (identities: Readonly<Map<string, string>>, stored: Stored): PlanEntry[] =>
  entriesOf(
    LAYERS.filter((layer) => layer.scope === "all").map((layer) => layer.name),
    { identities, leftOut: [], runner: SHARED_RUNNER, stored },
  );
