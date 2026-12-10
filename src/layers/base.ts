// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerHook, PackContext } from "./index";
import { RefusalError, eachInOrder, isNotFound, startsWithAny } from "../lib";
import { dirname, join } from "node:path/posix";
import { mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import type { BuildContext } from "../recipes";
import { checkOpensslHidden } from "./base-openssl";
import { relocateAll } from "./base-relocate";
import { tmpdir } from "node:os";
import { walkTree } from "../tree";
import { writeFlags } from "./base-flags";

/**
 * The base layer's work around its recipes. Several of its packages install more than the
 * libraries the later layers link: programs, scripts, data and documentation, with no option to
 * leave them out. What a component installs is recorded, and what the layer does not ship is
 * deleted: all of a package built only for another's `configure`, and the parts of a few others
 * outside the files they are kept for. Before packing, the pkg-config files are made to find the
 * prefix from their own location, the variant's flags are written for the consumers that compile
 * C of their own, and on Linux a program linking libcups is checked to keep the static OpenSSL's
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

const NONE = 0;

/** What each component a build installed and the layer keeps, by component. */
type Installed = Readonly<Map<string, readonly string[]>>;

const filesIn = async (prefix: string): Promise<Set<string>> => {
  const entries = await walkTree(prefix);
  return new Set(entries.map((entry) => entry.path));
};

/** Whether a directory exists and holds nothing; any error but a missing directory is thrown. */
const isEmptyDir = async (path: string): Promise<boolean> => {
  try {
    const left = await readdir(path);
    return left.length === NONE;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
};

/** Removes a directory of the prefix and those above it, as long as each is empty. */
const removeEmptyDirs = async (prefix: string, dir: string): Promise<void> => {
  if (dir === "." || dir === "") {
    return;
  }
  if (!(await isEmptyDir(join(prefix, dir)))) {
    return;
  }
  await rmdir(join(prefix, dir));
  await removeEmptyDirs(prefix, dirname(dir));
};

/**
 * Deletes files of the prefix, and the directories they leave empty, so that a package that
 * leaves nothing behind leaves no directory either.
 */
const deleteAll = async (prefix: string, paths: readonly string[]): Promise<void> => {
  await Promise.all(
    paths.map(async (path) => {
      await rm(join(prefix, path), { force: true });
    }),
  );
  const dirs = [...new Set(paths.map((path) => dirname(path)))].toSorted(
    (first, second) => second.length - first.length,
  );
  await eachInOrder(
    dirs.map((dir) => ({ dir })),
    async ({ dir }: Readonly<{ dir: string }>) => {
      await removeEmptyDirs(prefix, dir);
    },
  );
};

/**
 * The kept files a component names in full, not by the start of a path, that it did not install.
 * A component whose options leave out what it is kept for installs other files without failing.
 */
export const missingKept = (name: string, added: readonly string[]): string[] => {
  const { [name]: kept = [] } = KEPT;
  return kept.filter((path) => !/[./]$/u.test(path) && !added.includes(path));
};

/**
 * Deletes what a component installed outside its kept files, given the files of the prefix
 * before it, and returns what is left. A kept file it did not install stops the build.
 */
const afterInstall = async (
  ctx: BuildContext,
  before: Readonly<Set<string>>,
): Promise<string[]> => {
  const now = await filesIn(ctx.prefix);
  const added = [...now].filter((path) => !before.has(path));
  const missing = missingKept(ctx.component.name, added);
  if (missing.length > NONE) {
    throw new RefusalError(
      `${ctx.component.name} installed none of ${missing.join(", ")}, which the base layer keeps it for`,
    );
  }
  const { [ctx.component.name]: kept } = KEPT;
  const shipped = (path: string): boolean => {
    if (kept) {
      return startsWithAny(path, kept);
    }
    return !startsWithAny(path, UNSHIPPED);
  };
  await deleteAll(
    ctx.prefix,
    added.filter((path) => !shipped(path)),
  );
  return added.filter((path) => shipped(path));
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

/** Whether a file a component installed is deleted before packing. */
const isUnpacked = (name: string, path: string): boolean =>
  BUILD_ONLY.includes(name) || startsWithAny(path, UNPACKED[name] ?? []);

/**
 * Deletes the build-only packages and files, relocates what is left, and returns the components
 * built.
 */
const pruneAndRelocate = async (prefix: string, record: Installed): Promise<string[]> => {
  const unshipped = [...record.entries()].flatMap(
    ([name, paths]: readonly [string, readonly string[]]) =>
      paths.filter((path) => isUnpacked(name, path)),
  );
  await deleteAll(prefix, unshipped);
  const shipped = [...record.entries()].flatMap(
    ([name, paths]: readonly [string, readonly string[]]) =>
      paths.filter((path) => !isUnpacked(name, path)),
  );
  await relocateAll(prefix, shipped);
  return [...record.keys()];
};

/**
 * Readies the prefix for packing, writes the flags, and checks how libcups holds OpenSSL when the
 * layer built it.
 */
const beforePack = async (pack: PackContext, installed: Installed): Promise<void> => {
  const ctx = basePackOf(pack);
  const built = await pruneAndRelocate(ctx.prefix, installed);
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
  let before: Readonly<Set<string>> = new Set();
  const installed = new Map<string, readonly string[]>();
  return {
    afterComponent: async (ctx): Promise<void> => {
      installed.set(ctx.component.name, await afterInstall(ctx, before));
    },
    beforeComponent: async (ctx): Promise<void> => {
      before = await filesIn(ctx.prefix);
    },
    beforePack: async (ctx): Promise<void> => {
      await beforePack(ctx, installed);
    },
  };
};
