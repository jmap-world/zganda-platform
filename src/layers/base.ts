// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type InstallTracker, type PruneRules, missingIn, trackInstalls } from "./prune";
import type { LayerHook, PackContext } from "./index";
import { RefusalError } from "../lib";
import { writeFlags } from "./base-flags";

/**
 * The base layer's work around its recipes. Several of its packages install more than the
 * libraries the later layers link: programs, scripts, data and documentation, with no option to
 * leave them out. What a component installs is recorded, and what the layer does not ship is
 * deleted: the parts of a few packages outside the files they are kept for. Before packing, the
 * pkg-config files are made to find the prefix from their own location, and the variant's flags
 * are written for the consumers that compile C of their own. The finish step of every layer then
 * checks, on Windows, that the pkg-config files name libraries the prefix holds.
 */

/** The files of each component the layer keeps, by path or by the start of a path. */
export const KEPT: Readonly<Record<string, readonly string[]>> = {
  gettext: [
    "include/libintl.h",
    "lib/libintl.",
    "bin/msgen",
    "bin/msgfilter",
    "bin/msgfmt",
    "bin/msgmerge",
    "bin/xgettext",
  ],
  "gettext-runtime": ["include/libintl.h", "lib/libintl.", "lib/intl."],
  libiconv: [
    "include/iconv.h",
    "include/libcharset.h",
    "include/localcharset.h",
    "lib/libiconv.",
    "lib/iconv.",
    "lib/libcharset.",
    "lib/charset.",
  ],
};

/**
 * What no component without a list of kept files ships: documentation, XML catalogues,
 * and the scripts that print a library's flags, which the later layers do not run (they ask
 * pkg-config and CMake) and which no option leaves out. A program is not listed: one that a
 * component installs is turned off in its options, or the hardening check finds it.
 */
const UNSHIPPED: readonly string[] = [
  "bin/libpng-config",
  "bin/libpng16-config",
  "bin/pcre2-config",
  "share/doc/",
  "share/gtk-doc/",
  "share/info/",
  "share/man/",
  "share/xml/",
];

/**
 * The kept files a component names in full, not by the start of a path, that it did not install.
 */
export const missingKept = (name: string, added: readonly string[]): string[] =>
  missingIn(KEPT, name, added);

const RULES: PruneRules = {
  kept: KEPT,
  layer: "base",
  unshipped: UNSHIPPED,
};

/** What a build of the base layer has: it is built per variant, so all of these. */
export interface BasePack {
  readonly prefix: string;
  readonly flags: NonNullable<PackContext["flags"]>;
  readonly toolchain: NonNullable<PackContext["toolchain"]>;
  readonly variant: NonNullable<PackContext["variant"]>;
}

/** The pack context of a base build, refused when it lacks what a variant's build has. */
export const basePackOf = (ctx: PackContext): BasePack => {
  const { flags, prefix, toolchain, variant } = ctx;
  if (!flags || !toolchain || !variant) {
    throw new RefusalError(
      "the base layer is built per variant, but its pack context has no flags, toolchain or variant",
    );
  }
  return { flags, prefix, toolchain, variant };
};

/** Readies the prefix for packing and writes the flags. */
const beforePack = async (pack: PackContext, tracker: InstallTracker): Promise<void> => {
  const ctx = basePackOf(pack);
  await tracker.beforePack(ctx.prefix);
  await writeFlags(ctx);
};

/** The hooks of one build of the base layer, with the state that build keeps. */
export const baseHook = (): LayerHook => {
  const tracker = trackInstalls(RULES);
  return {
    afterComponent: tracker.afterComponent,
    beforeComponent: tracker.beforeComponent,
    beforePack: async (ctx): Promise<void> => {
      await beforePack(ctx, tracker);
    },
  };
};
