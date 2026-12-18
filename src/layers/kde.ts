// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerHook, PackContext } from "./index";
import { type Os, PLATFORMS, hostPlatform } from "../platform";
import { type PruneRules, trackInstalls } from "./prune";
import { RefusalError, run } from "../lib";
import { URL, fileURLToPath } from "node:url";
import { file, write } from "bun";
import { BUILD_PATHS } from "../build-paths";
import type { BuildContext } from "../recipes";
import { applyPatches } from "../patch";
import { dirname } from "node:path/posix";
import { fetchSource } from "../fetch";
import { filesIn } from "./qt";
import { msys2Root } from "../tool-installs";
import process from "node:process";
import { rm } from "node:fs/promises";
import { walkTree } from "../tree";

/**
 * The `kde` layer's work around its recipe.
 *
 * - The layer ships libraries, QML modules, Qt plugins and their data. The programs a project
 *   installs in `bin/` or `lib/libexec/` are left out unless its CMake package names them: those
 *   are the tools a consumer's build runs, such as `kconfig_compiler`, and the programs a library
 *   starts, such as SnoreToast. A package that names a file it did not ship fails to load.
 * - KImageFormats, Sonnet's back ends and fcitx5-qt install static plugins that no CMake package
 *   names. The layer adds one, `cmake/ZgandaPlatformPluginsConfig.cmake`, with an imported target
 *   for each, and checks that every archive it names was built.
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
const PROGRAM_DIRS: readonly string[] = ["bin/", "lib/libexec/"];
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

/** The package of imported targets for the static plugins that no KDE project's package names. */
const PLUGIN_PACKAGE = fileURLToPath(
  new URL("../../cmake/ZgandaPlatformPluginsConfig.cmake", import.meta.url),
);
const PLUGIN_PACKAGE_DEST = "lib/cmake/ZgandaPlatformPlugins/ZgandaPlatformPluginsConfig.cmake";

/** A plugin's line in the package: the systems it is built for, its name and its directory. */
const PLUGIN_LINE = /^_zganda_plugin\((?<systems>\w+) (?<name>\S+) (?<dir>\S+)/gmu;

/** The words of a plugin's line that select each operating system, as CMake's variables do. */
const PLUGIN_SYSTEMS: Readonly<Record<Os, readonly string[]>> = {
  linux: ["ALL", "UNIX", "LINUX"],
  macos: ["ALL", "UNIX", "APPLE"],
  windows: ["ALL", "WIN32"],
};

/** A static library's file in a directory, by its name, with MSVC's naming on Windows. */
const archiveOf = (os: Os, dir: string, name: string): string => {
  if (os === "windows") {
    return `${dir}/${name}.lib`;
  }
  return `${dir}/lib${name}.a`;
};

/**
 * The archives, by path under the prefix, that the package's text names for an operating system:
 * `libkimg_qoi.a`, and `kimg_qoi.lib` with MSVC's naming on Windows.
 */
export const pluginArchives = (text: string, os: Os): string[] => {
  const archives: string[] = [];
  for (const { groups } of text.matchAll(PLUGIN_LINE)) {
    const { dir = "", name = "", systems = "" } = groups ?? {};
    if (PLUGIN_SYSTEMS[os].includes(systems)) {
      archives.push(archiveOf(os, dir, name));
    }
  }
  return archives;
};

/** The operating system a layer is packed for: its variant's, or this machine's. */
const osOf = ({ variant }: PackContext): Os => {
  if (variant) {
    return PLATFORMS[variant.platform].os;
  }
  return PLATFORMS[hostPlatform()].os;
};

/**
 * Installs the plugin package and refuses a build in which an archive it names for the build's
 * system is missing: a plugin renamed or left out, as KImageFormats leaves out the plugin of a
 * format whose library pkg-config does not find.
 */
const installPluginPackage = async (ctx: PackContext): Promise<void> => {
  const text = await file(PLUGIN_PACKAGE).text();
  const archives = pluginArchives(text, osOf(ctx));
  if (archives.length === NONE) {
    throw new RefusalError(`${PLUGIN_PACKAGE} names no plugin in a line the layer reads`);
  }
  const exists = await Promise.all(
    archives.map(async (path) => {
      const found = await file(`${ctx.prefix}/${path}`).exists();
      return found;
    }),
  );
  const missing = archives.filter((_path, index) => exists[index] !== true);
  if (missing.length > NONE) {
    throw new RefusalError(`the layer installed no plugin archive ${missing.join(", ")}`);
  }
  await write(`${ctx.prefix}/${PLUGIN_PACKAGE_DEST}`, text);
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

/**
 * Runs `pass` until it succeeds. A link whose target is not made yet is refused, and its target
 * may itself be such a link, so a chain of links needs a pass for each link in it, and one more
 * when its last target comes later in the archive. Each further pass makes what is missing and
 * leaves what exists; `count` gives the links made so far, and a pass that makes none more ends
 * the unpacking, since another would make none either.
 */
export const passUntilDone = async (
  pass: () => Promise<void>,
  count: () => Promise<number>,
  before = NONE,
): Promise<void> => {
  try {
    await pass();
  } catch (error) {
    const made = await count();
    if (made <= before) {
      throw new RefusalError(
        `breeze-icons' links stopped at ${String(made)}: a pass made no link more`,
        { cause: error },
      );
    }
    await passUntilDone(pass, count, made);
  }
};

/** The symbolic links under `dir`. */
const linksIn = async (dir: string): Promise<number> => {
  const entries = await walkTree(dir);
  return entries.filter((entry) => entry.kind === "symlink").length;
};

/**
 * Unpacks breeze-icons again with its links as native links, checks that the tree holds as many
 * links as the archive, and applies the component's patches to the new tree.
 */
const unpackBreezeIcons = async (ctx: BuildContext): Promise<void> => {
  const archive = await fetchSource(ctx.component, "source", ctx.cache);
  await rm(ctx.source, { force: true, recursive: true });
  await passUntilDone(
    async () => {
      await run(linkedUnpackCommand(archive, dirname(ctx.source)), { env: msys2TarEnv() });
    },
    async () => {
      const made = await linksIn(ctx.source);
      return made;
    },
  );
  const listing = await run([...MSYS2_TAR, "-tvJf", archive], { env: msys2TarEnv() });
  const made = await linksIn(ctx.source);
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
      await installPluginPackage(ctx);
      await tracker.beforePack(ctx.prefix);
    },
  };
};
