// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Below } from "../below";
import { RefusalError } from "../lib";
import { isTable } from "../toml-table";
import { layerNameOf } from "../layer-names";
import { layersOfVariant } from "../layers";
import { variantById } from "../platform";

/** One job of the smoke workflow: a variant, its runner, and every layer it is made of. */
export interface SmokeEntry {
  readonly variant: string;
  readonly runner: string;
  /** The image a Linux job runs in, by digest; absent on the other systems. */
  readonly container?: string;
  readonly layers: readonly Below[];
}

const SHA256 = /^[0-9a-f]{64}$/u;

/** A layer of a variant's `smoke` list, refused unless it names its layer, key and identity. */
const smokeLayerOf = (layer: unknown, variant: string): Below => {
  if (
    !isTable(layer) ||
    typeof layer["layer"] !== "string" ||
    typeof layer["key"] !== "string" ||
    typeof layer["identity"] !== "string" ||
    !SHA256.test(layer["identity"])
  ) {
    throw new RefusalError(
      `each layer of ${variant}'s smoke test needs its layer, key and identity`,
    );
  }
  return { identity: layer["identity"], key: layer["key"], layer: layerNameOf(layer["layer"]) };
};

/** The smoke job of one variant of the plan. */
const smokeEntryOf = (variant: unknown): SmokeEntry => {
  if (
    !isTable(variant) ||
    typeof variant["variant"] !== "string" ||
    typeof variant["runner"] !== "string" ||
    !Array.isArray(variant["smoke"])
  ) {
    throw new RefusalError("each variant of the plan needs its id, runner and smoke layers");
  }
  const { runner, variant: id } = variant;
  const layers = variant["smoke"].map((layer: unknown) => smokeLayerOf(layer, id));
  if (typeof variant["container"] === "string") {
    return { container: variant["container"], layers, runner, variant: id };
  }
  return { layers, runner, variant: id };
};

/**
 * The smoke jobs of a platform's plan, as `bun src/plan.ts --platform` prints it: one for each
 * variant it plans, on the variant's runner and in its image, with every layer it is made of.
 */
export const smokeMatrix = (plan: unknown): SmokeEntry[] => {
  if (!isTable(plan) || !Array.isArray(plan["variants"])) {
    throw new RefusalError("the plan must be the object `bun src/plan.ts --platform` prints");
  }
  return plan["variants"].map((variant: unknown) => smokeEntryOf(variant));
};

/** Each layer as `<layer>@<key>`. */
const named = (list: readonly Readonly<{ layer: string; key: string }>[]): string[] =>
  list.map(({ key, layer }) => `${layer}@${key}`);

/** Refuses a list of layers that is not exactly the variant's, in build order. */
export const checkLayers = (layers: readonly Below[], variant: string): void => {
  const expected = named(layersOfVariant(variantById(variant)));
  const given = named(layers);
  if (given.join(" ") !== expected.join(" ")) {
    throw new RefusalError(
      `the layers given are ${given.join(", ")}, not those of ${variant}: ${expected.join(", ")}`,
    );
  }
};
