// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, FlagsView } from "../recipes";
import type { LayerHook, PackContext } from "./index";
import { RefusalError, jsonText, startsWithAny } from "../lib";
import { type Toolchain, flagsFor } from "../flags";
import { basename, dirname, join } from "node:path/posix";
import { byCodeUnits, walkTree } from "../tree";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { PLACEHOLDERS } from "./toolchain";
import { TOOLCHAIN_DIR } from "../toolchain";
import { checkOpensslHidden } from "./base-openssl";
import { file } from "bun";
import { relocateAll } from "./base-relocate";
import { tmpdir } from "node:os";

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
  "speech-dispatcher": [
    "include/speech-dispatcher/",
    "lib/libspeechd.a",
    "lib/pkgconfig/speech-dispatcher.pc",
  ],
};

/** Built only because speech-dispatcher's `configure` requires them; nothing links them. */
export const BUILD_ONLY: readonly string[] = ["dotconf", "libsndfile"];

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

/** Where the flags of the variant are written, for C compiled outside the platform. */
export const FLAGS_FILE = "share/zganda-platform/flags.json";

const NONE = 0;

/** What each component a build installed and the layer keeps, by component. */
type Installed = Readonly<Map<string, readonly string[]>>;

const filesIn = async (prefix: string): Promise<Set<string>> => {
  const entries = await walkTree(prefix);
  return new Set(entries.map((entry) => entry.path));
};

const deleteAll = async (prefix: string, paths: readonly string[]): Promise<void> => {
  await Promise.all(
    paths.map(async (path) => {
      await rm(join(prefix, path), { force: true });
    }),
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

/** A value with the keys of every object in it sorted, so that equal values print equally. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => sortedKeys(item));
  }
  if (typeof value === "object" && value !== null) {
    const entries = new Map(Object.entries(value));
    return Object.fromEntries(
      [...entries.keys()].toSorted(byCodeUnits).map((key) => [key, sortedKeys(entries.get(key))]),
    );
  }
  return value;
};

/**
 * `Flags` as canonical JSON: keys sorted by UTF-16 code units at every level, two spaces of
 * indent, a final newline.
 */
export const flagsJson = (flags: FlagsView): string => jsonText(sortedKeys(flags));

/** Whether a path is a directory or inside it, compared by whole path components. */
const isWithin = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

/** A program of the toolchain as a consumer finds it: from `{prefix}`, or by name on PATH. */
const portablePath = (path: string, prefix: string): string => {
  if (isWithin(path, prefix)) {
    return `${PLACEHOLDERS.prefix}${path.slice(prefix.length)}`;
  }
  return basename(path);
};

/**
 * The toolchain as every consumer has it: its own programs under `{prefix}`, and on Windows
 * MSVC's by name, which each machine's vcvarsall puts on PATH from a directory of its own.
 */
export const portableToolchain = (toolchain: Toolchain, prefix: string): Toolchain => {
  const { ar, cc, cxx, nm, ranlib, readobj } = toolchain;
  let { root } = toolchain;
  if (!isWithin(root, prefix)) {
    root = join(prefix, TOOLCHAIN_DIR);
  }
  return {
    ar: portablePath(ar, prefix),
    cc: portablePath(cc, prefix),
    cxx: portablePath(cxx, prefix),
    nm: portablePath(nm, prefix),
    ranlib: portablePath(ranlib, prefix),
    readobj: portablePath(readobj, prefix),
    root: portablePath(root, prefix),
  };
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

/**
 * Writes the variant's flags with `{prefix}` for the directory the layers are unpacked into and
 * `{build}` for the directory sources are built in, as `toolchain/toolchain.json` writes them.
 */
const writeFlags = async (ctx: BasePack): Promise<void> => {
  const { flags, prefix, toolchain, variant } = ctx;
  const portable = flagsFor(variant, portableToolchain(toolchain, prefix), {
    buildRoot: PLACEHOLDERS.build,
    epoch: Number(flags.env["SOURCE_DATE_EPOCH"]),
  });
  const path = join(prefix, FLAGS_FILE);
  await mkdir(dirname(path), { recursive: true });
  await file(path).write(flagsJson(portable));
};

/** Deletes the build-only packages, relocates what is left, and returns the components built. */
const pruneAndRelocate = async (prefix: string, record: Installed): Promise<string[]> => {
  const unshipped = BUILD_ONLY.flatMap((name) => record.get(name) ?? []);
  await deleteAll(prefix, unshipped);
  const shipped = [...record.keys()]
    .filter((name) => !BUILD_ONLY.includes(name))
    .flatMap((name) => record.get(name) ?? []);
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
