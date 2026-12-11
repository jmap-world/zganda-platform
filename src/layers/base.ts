// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type InstallTracker, type PruneRules, missingIn, trackInstalls } from "./prune";
import type { LayerHook, PackContext } from "./index";
import { mkdtemp, rm } from "node:fs/promises";
import { PLATFORMS } from "../platform";
import { RefusalError } from "../lib";
import { checkMsvcLibraries } from "../checks/pkg-config-libs";
import { checkOpensslHidden } from "./base-openssl";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";
import { writeFlags } from "./base-flags";

/**
 * The base layer's work around its recipes. Several of its packages install more than the
 * libraries the later layers link: programs, scripts, data and documentation, with no option to
 * leave them out. What a component installs is recorded, and what the layer does not ship is
 * deleted: all of a package built only for another's `configure`, and the parts of a few others
 * outside the files they are kept for. Before packing, the pkg-config files are made to find the
 * prefix from their own location, and on Windows checked to name libraries the prefix holds; the
 * variant's flags are written for the consumers that compile C of their own, and on Linux a program linking libcups is checked to keep the static OpenSSL's
 * symbols to itself.
 */

/** The files of each component the layer keeps, by path or by the start of a path. */
export const KEPT: Readonly<Record<string, readonly string[]>> = {
  gettext: ["include/libintl.h", "lib/libintl.", "bin/msgfmt", "bin/msgmerge"],
  "gettext-runtime": ["include/libintl.h", "lib/libintl.", "lib/intl."],
  libcanberra: ["include/canberra.h", "lib/libcanberra.a", "lib/pkgconfig/libcanberra.pc"],
  libcups: ["include/cups/", "lib/libcups.a", "lib/pkgconfig/cups.pc"],
  libiconv: [
    "include/iconv.h",
    "include/libcharset.h",
    "include/localcharset.h",
    "lib/libiconv.",
    "lib/iconv.",
    "lib/libcharset.",
    "lib/charset.",
  ],
  libltdl: ["include/ltdl.h", "include/libltdl/", "lib/libltdl.a"],
  openssl: [
    "include/openssl/",
    "lib/libcrypto.a",
    "lib/libssl.a",
    "lib/pkgconfig/libcrypto.pc",
    "lib/pkgconfig/libssl.pc",
    "lib/pkgconfig/openssl.pc",
  ],
  "speech-dispatcher": [
    "include/speech-dispatcher/",
    "lib/libspeechd.a",
    "lib/pkgconfig/speech-dispatcher.pc",
  ],
};

/** Built only because speech-dispatcher's `configure` requires them; nothing links them. */
export const BUILD_ONLY: readonly string[] = ["dotconf", "libsndfile"];

/**
 * Kept files that the later components of the layer build with, deleted before packing. libcups
 * compiles with OpenSSL's headers and finds it through its pkg-config files; its own headers do
 * not include OpenSSL's, and `cups.pc` names the archives itself. Without headers, pkg-config
 * files or CMake package files, Qt's FindOpenSSL finds no OpenSSL in the prefix and takes the
 * system's, which Qt loads at run time.
 */
export const UNPACKED: Readonly<Record<string, readonly string[]>> = {
  openssl: ["include/openssl/", "lib/pkgconfig/"],
};

/**
 * What no component without a list of kept files ships: documentation, D-Bus's XML catalogue,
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
  buildOnly: BUILD_ONLY,
  kept: KEPT,
  layer: "base",
  unpacked: UNPACKED,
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

const NONE = 0;

/**
 * On Windows, refuses a pkg-config file whose `Libs:` names a library the prefix does not hold:
 * MSVC's linker reads `-lfoo` as `foo.lib`, and several projects name their MSVC static library
 * otherwise.
 */
const checkPackageFiles = async (ctx: BasePack): Promise<void> => {
  if (PLATFORMS[ctx.variant.platform].os !== "windows") {
    return;
  }
  const unfound = await checkMsvcLibraries(ctx.prefix);
  if (unfound.length > NONE) {
    throw new RefusalError(unfound.join("\n"));
  }
};

/**
 * Readies the prefix for packing, checks the pkg-config files on Windows, writes the flags, and checks how libcups holds OpenSSL when the
 * layer built it.
 */
const beforePack = async (pack: PackContext, tracker: InstallTracker): Promise<void> => {
  const ctx = basePackOf(pack);
  const built = await tracker.beforePack(ctx.prefix);
  await checkPackageFiles(ctx);
  await writeFlags(ctx);
  if (!built.includes("libcups")) {
    return;
  }
  const work = await mkdtemp(join(tmpdir(), "zp-openssl-"));
  try {
    await checkOpensslHidden(ctx, work);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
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
