// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The layers, in build order. */
export const LAYER_NAMES = [
  "toolchain",
  "base",
  "icu",
  "media",
  "qt-tools",
  "qt",
  "qtpdf",
  "kde",
  "fonts",
  "dictionaries",
] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

/**
 * The layers whose Linux jobs run in the container and install packages with apt. `fonts` and
 * `dictionaries` are built once for every platform, outside it.
 */
export const CONTAINER_LAYERS = [
  "toolchain",
  "base",
  "icu",
  "media",
  "qt-tools",
  "qt",
  "qtpdf",
  "kde",
] as const satisfies readonly LayerName[];
