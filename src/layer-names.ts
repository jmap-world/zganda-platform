// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "./lib";

/** The layers, in build order. */
export const LAYER_NAMES = [
  "toolchain",
  "base",
  "icu",
  "media",
  "qt-tools-base",
  "qt-tools-rest",
  "qt-base",
  "qt-declarative",
  "qt-rest",
  "qtpdf",
  "kde",
  "fonts",
  "dictionaries",
] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

/** The layer named so, or a refusal that lists the layers. */
export const layerNameOf = (name: string): LayerName => {
  const found = LAYER_NAMES.find((candidate) => candidate === name);
  if (!found) {
    throw new RefusalError(`unknown layer \`${name}\`: use one of ${LAYER_NAMES.join(", ")}`);
  }
  return found;
};

/**
 * The layers whose Linux jobs run in the container and install packages with apt. `fonts` and
 * `dictionaries` are built once for every platform, outside it.
 */
export const CONTAINER_LAYERS = [
  "toolchain",
  "base",
  "icu",
  "media",
  "qt-tools-base",
  "qt-tools-rest",
  "qt-base",
  "qt-declarative",
  "qt-rest",
  "qtpdf",
  "kde",
] as const satisfies readonly LayerName[];
