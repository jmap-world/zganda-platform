// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type PruneRules, trackInstalls } from "./prune";
import type { LayerHook } from "./index";

/**
 * The ICU layer's work around its recipe. ICU builds its data into `libicudata` with tools of its
 * own, which it installs with their manual pages, its build's makefile fragments and its tool
 * library; there is no option to build the data and leave the tools out. Only the libraries, their
 * headers and pkg-config files are kept, and the pkg-config files are made to find the prefix from
 * where the layer is unpacked.
 */

/** The four libraries the layer ships: common, internationalisation, I/O and data. */
const LIBRARIES: readonly string[] = ["uc", "i18n", "io", "data"];

/**
 * The names of the libraries built with MSVC, which differ from the Unix ones for the
 * internationalisation and data libraries. A library is named by the start of its file name,
 * since a build for one system installs none of the other's.
 */
const MSVC_LIBRARIES: readonly string[] = ["uc", "in", "io", "dt"];

export const ICU_KEPT: Readonly<Record<string, readonly string[]>> = {
  icu: [
    "include/unicode/",
    ...LIBRARIES.map((name) => `lib/libicu${name}.`),
    ...MSVC_LIBRARIES.map((name) => `lib/icu${name}.`),
    "lib/pkgconfig/icu-uc.pc",
    "lib/pkgconfig/icu-i18n.pc",
    "lib/pkgconfig/icu-io.pc",
  ],
};

const ICU_RULES: PruneRules = {
  buildOnly: [],
  kept: ICU_KEPT,
  layer: "icu",
  unpacked: {},
  unshipped: [],
};

/** The hooks of one build of the ICU layer, with the state that build keeps. */
export const icuHook = (): LayerHook => {
  const tracker = trackInstalls(ICU_RULES);
  return {
    afterComponent: tracker.afterComponent,
    beforeComponent: tracker.beforeComponent,
    beforePack: async (ctx): Promise<void> => {
      await tracker.beforePack(ctx.prefix);
    },
  };
};
