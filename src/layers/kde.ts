// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type PruneRules, trackInstalls } from "./prune";
import { RefusalError, run } from "../lib";
import { applyPatches, fetchSource } from "../fetch";
import { BUILD_PATHS } from "../build-paths";
import type { BuildContext } from "../recipes";
import type { LayerHook } from "./index";
import { PLATFORMS } from "../platform";
import { dirname } from "node:path/posix";
import { file } from "bun";
import { filesIn } from "./qt";
import { msys2Root } from "../tool-installs";
import process from "node:process";
import { rm } from "node:fs/promises";
import { walkTree } from "../tree";

/**
 * The `kde` layer's work around its recipe.
 *
 * - The layer ships libraries, QML modules, Qt plugins and their data. The programs a project
 *   installs in `bin/` or `libexec/` are left out unless its CMake package names them: those are
 *   the tools a consumer's build runs, such as `kconfig_compiler`, and the programs a library
 *   starts, such as SnoreToast. A package that names a file it did not ship fails to load.
 * - On Windows, breeze-icons' archive is unpacked again with MSYS2's GNU tar, which makes its
 *   symbolic links as native links of the right kind. Windows' bsdtar decides between a file
 *   link and a directory link from the target's name alone, so the links to directories, such as
 *   `22@2x -> 22`, are made as links to files and lead nowhere; the icon resource generator then
 *   stops.
 */

/**
 * What no component ships: the documentation, the launchers and D-Bus service files of the
 * desktop programs the layer leaves out, whose service files name the programs by the build's
 * absolute path, the desktop's AppStream entries, and qmake's module files, which name the prefix
 * absolutely and which no consumer of a static KDE reads.
 */
const KDE_UNSHIPPED: readonly string[] = [
  "share/doc/",
  "share/man/",
  "share/info/",
  "share/applications/",
  "share/dbus-1/",
  "share/metainfo/",
  "mkspecs/",
];

const KDE_RULES: PruneRules = {
  buildOnly: [],
  kept: {},
  layer: "kde",
  unpacked: {},
  unshipped: KDE_UNSHIPPED,
};

const NONE = 0;
const PROGRAM_DIRS: readonly string[] = ["bin/", "libexec/"];
const CMAKE_PACKAGE_FILE = /^lib\/cmake\/.+\.cmake$/u;
const IMPORT_PREFIX = `\${_IMPORT_PREFIX}/`;

/**
 * The files among `added` in a program directory that none of `packages`, the text of the CMake
 * package files the same project installed, names as an imported target's file.
 */
export const unexportedPrograms = (
  added: readonly string[],
  packages: readonly string[],
): string[] =>
  added.filter(
    (path) =>
      PROGRAM_DIRS.some((dir) => path.startsWith(dir)) &&
      !packages.some((text) => text.includes(`${IMPORT_PREFIX}${path}"`)),
  );

/**
 * The formats whose plugin KImageFormats must install, as its pin asks. HEIF and JPEG XL are
 * found through pkg-config, which no option can make required, so a missing library would
 * otherwise leave a plugin out without failing the build.
 */
const IMAGE_FORMATS: readonly string[] = ["avif", "exr", "heif", "jp2", "jxl", "raw"];

/** The formats of `IMAGE_FORMATS` with no static plugin among `added`. */
export const missingImageFormats = (added: readonly string[]): string[] =>
  IMAGE_FORMATS.filter(
    (format) =>
      !added.some((path) =>
        new RegExp(`^plugins/imageformats/(?:lib)?kimg_${format}d?\\.(?:a|lib)$`, "u").test(path),
      ),
  );

/** Refuses a KImageFormats build that left out the plugin of a format it must read. */
const checkImageFormats = (added: readonly string[]): void => {
  const missing = missingImageFormats(added);
  if (missing.length > NONE) {
    throw new RefusalError(`KImageFormats installed no plugin for: ${missing.join(", ")}`);
  }
};

/** Deletes the programs a component installed that its package does not export. */
const dropUnexportedPrograms = async (
  ctx: BuildContext,
  added: readonly string[],
): Promise<void> => {
  const packages = await Promise.all(
    added
      .filter((path) => CMAKE_PACKAGE_FILE.test(path))
      .map(async (path) => {
        const text = await file(`${ctx.prefix}/${path}`).text();
        return text;
      }),
  );
  await Promise.all(
    unexportedPrograms(added, packages).map(async (path) => {
      await rm(`${ctx.prefix}/${path}`, { force: true });
    }),
  );
};

/** MSYS2's directory of programs: its GNU tar and the xz it decompresses with. */
const MSYS2_BIN = `${msys2Root(BUILD_PATHS.windows.tools)}/usr/bin`;

/**
 * How MSYS2's programs run from a native process: with their own directory first on PATH, and
 * with symbolic links made as native Windows links, never as copies; a link whose target does
 * not exist yet is refused rather than made as the wrong kind.
 */
const msys2TarEnv = (): Readonly<Record<string, string>> => ({
  MSYS: "winsymlinks:nativestrict",
  PATH: `${MSYS2_BIN};${process.env["PATH"] ?? ""}`,
});

/**
 * GNU tar reads a colon in an archive's name as the name of a remote host; `--force-local` keeps
 * `D:/...` a local file.
 */
const MSYS2_TAR = [`${MSYS2_BIN}/tar.exe`, "--force-local"];

/**
 * A link before its target in the archive is refused on a first pass. Each further pass makes
 * what is missing, leaving what exists; the links of breeze-icons need two, and a pass that
 * succeeds has made every one.
 */
const UNPACK_PASSES = 3;
const FIRST_PASS = 1;

/** The tar command of an unpacking pass: one that leaves the files already there. */
const linkedUnpackCommand = (archive: string, dest: string): string[] => [
  ...MSYS2_TAR,
  "--skip-old-files",
  "-C",
  dest,
  "-xJf",
  archive,
];

/** The number of symbolic links in a GNU tar listing of an archive, `tar -tv`. */
export const linksListed = (listing: string): number =>
  listing.split(/\r?\n/u).filter((line) => line.startsWith("l")).length;

const unpackInPasses = async (archive: string, dest: string, pass: number): Promise<void> => {
  try {
    await run(linkedUnpackCommand(archive, dest), { env: msys2TarEnv() });
  } catch (error) {
    if (pass >= UNPACK_PASSES) {
      throw new RefusalError(
        `breeze-icons' links still could not all be made after ${UNPACK_PASSES} passes`,
        { cause: error },
      );
    }
    await unpackInPasses(archive, dest, pass + FIRST_PASS);
  }
};

/**
 * Unpacks breeze-icons again with its links as native links, checks that the tree holds as many
 * links as the archive, and applies the component's patches to the new tree.
 */
const unpackBreezeIcons = async (ctx: BuildContext): Promise<void> => {
  const archive = await fetchSource(ctx.component, "source", ctx.cache);
  await rm(ctx.source, { force: true, recursive: true });
  await unpackInPasses(archive, dirname(ctx.source), FIRST_PASS);
  const listing = await run([...MSYS2_TAR, "-tvJf", archive], { env: msys2TarEnv() });
  const entries = await walkTree(ctx.source);
  const made = entries.filter((entry) => entry.kind === "symlink").length;
  const listed = linksListed(listing);
  if (made !== listed) {
    throw new RefusalError(
      `breeze-icons' archive holds ${listed} symbolic links, but ${made} were made`,
    );
  }
  await applyPatches(ctx.component, ctx.source, ctx.repoRoot);
};

const isWindowsBuild = ({ variant }: BuildContext): boolean => {
  if (!variant) {
    return false;
  }
  return PLATFORMS[variant.platform].os === "windows";
};

/** The hooks of one build of the `kde` layer, with the state that build keeps. */
export const kdeHook = (): LayerHook => {
  const tracker = trackInstalls(KDE_RULES);
  let before: Readonly<Set<string>> = new Set();
  return {
    afterComponent: async (ctx): Promise<void> => {
      const now = await filesIn(ctx.prefix);
      const added = [...now].filter((path) => !before.has(path));
      if (ctx.component.name === "kimageformats") {
        checkImageFormats(added);
      }
      await dropUnexportedPrograms(ctx, added);
      await tracker.afterComponent(ctx);
    },
    beforeComponent: async (ctx): Promise<void> => {
      if (ctx.component.name === "breeze-icons" && isWindowsBuild(ctx)) {
        await unpackBreezeIcons(ctx);
      }
      await tracker.beforeComponent(ctx);
      before = await filesIn(ctx.prefix);
    },
    beforePack: async (ctx): Promise<void> => {
      await tracker.beforePack(ctx.prefix);
    },
  };
};
