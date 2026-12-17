// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Below } from "../below";
import { RefusalError } from "../lib";
import { layersOfVariant } from "../layers";
import { variantById } from "../platform";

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
