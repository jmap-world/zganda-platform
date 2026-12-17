// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The identities, sources and readings of a plan that the tests of planning share. */

import { LAYERS, baselineOf, layerKey } from "../src/layers";
import { PLATFORMS, VARIANTS } from "../src/platform";
import type { Placement, PlanEntry, PlanSources, PlatformPlan, Stored } from "../src/plan";
import { CryptoHasher } from "bun";

export const CONTAINER =
  "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391";

/** A made-up identity of one `<layer>@<key>`, distinct for each. */
export const fakeIdentity = (key: string): string =>
  new CryptoHasher("sha256").update(key).digest("hex");

/** An identity for every layer and key, as `allIdentities` returns them. */
export const IDENTITIES = new Map(
  LAYERS.flatMap((layer) => {
    if (layer.scope === "all") {
      return [`${layer.name}@all`];
    }
    if (layer.scope === "platform") {
      return Object.values(PLATFORMS).map(
        (platform) => `${layer.name}@${layerKey(layer, baselineOf(platform.id))}`,
      );
    }
    return VARIANTS.map((variant) => `${layer.name}@${variant.id}`);
  }).map((key) => [key, fakeIdentity(key)]),
);

export const NOTHING_STORED: Stored = () => false;
const PLACEMENT = { container: CONTAINER, leftOut: [] };

/** What a platform is planned from, with the stored layers and the placement given. */
export const sourcesWith = (
  stored: Stored,
  placement: Readonly<Placement> = PLACEMENT,
): PlanSources => ({
  identities: IDENTITIES,
  placement,
  stored,
});
/** Each entry as `<layer>@<key>`. */
export const named = (entries: readonly Readonly<{ layer: string; key: string }>[]): string[] =>
  entries.map(({ key, layer }) => `${layer}@${key}`);

/** Every entry of a platform's plan: the tools, the data and each variant's layers. */
export const everyEntry = (planned: Readonly<PlatformPlan>): PlanEntry[] => [
  ...planned.tools,
  ...planned.data,
  ...planned.variants.flatMap((variant) => variant.layers),
];
