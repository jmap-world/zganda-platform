// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Kind, Os } from "../platform";
import type { BuildPath } from "./relocatable";
import type { LayerName } from "../layer-names";
import { namesOf } from "../build-paths";

/**
 * The strings that hold the build's prefix and that a binary may still carry, each in the files
 * named and nowhere else. Each is either a directory that a relocatable program or library
 * rewrites at run time, finding where it is installed and replacing the prefix it was built with
 * by that directory before it opens anything, or a path in a program that no program linking the
 * layers runs. Any other string that holds a path of the build machine is still refused.
 */
export interface CompiledPathException {
  /**
   * The whole string, with `{prefix}` for the prefix the layer was built in, under either of its
   * spellings: CMake builds are given the Windows prefix by its long name.
   */
  readonly text: string;
  readonly layer: LayerName;
  /** The component the files come from; its entry can go stale only in a build that holds it. */
  readonly component: string;
  /** The operating system whose build holds the string; a build for another is not given it. */
  readonly os: Os;
  /** The kinds of variant whose build holds the string; a build of another kind is not given it. */
  readonly kinds: readonly Kind[];
  /** The files that may hold it, by path relative to the prefix. */
  readonly files: readonly string[];
  readonly reason: string;
}

const PREFIX = "{prefix}";
const EVERY_KIND: readonly Kind[] = ["debug", "release"];
/** The programs of gettext the base layer keeps; each links the libintl built with them. */
const GETTEXT_PROGRAMS = [
  "bin/msgen",
  "bin/msgfilter",
  "bin/msgfmt",
  "bin/msgmerge",
  "bin/xgettext",
];

/**
 * KConfig's update program, which the KDE layer keeps because KConfig's CMake package names it,
 * by where KDE installs internal programs: under the library directory, and beside the other
 * programs on Windows.
 */
const KCONF_UPDATE: Readonly<Record<Os, string>> = {
  macos: "lib/libexec/kf6/kconf_update",
  windows: "bin/kconf_update.exe",
};

/**
 * The library directory, which kconf_update holds as a UTF-16 string on every system: where it
 * looks for update scripts. No program linking the layer runs kconf_update; it updates the
 * configuration files of KDE's desktop programs.
 */
const kconfUpdateLibrary = (os: Os): CompiledPathException => ({
  component: "kconfig",
  files: [KCONF_UPDATE[os]],
  kinds: EVERY_KIND,
  layer: "kde",
  os,
  reason:
    "where kconf_update looks for update scripts after the data directories QStandardPaths " +
    "gives; it is a desktop tool that no program linking the layer runs",
  text: `${PREFIX}/lib`,
});

/**
 * The own path of kconf_update, which only `KConfig::checkUpdate` of the KConfigCore it links
 * uses, and which kconf_update never calls. A link that removes unused functions removes the
 * string with it, and every link does but a Windows debug one: on macOS the static Qt6::Core
 * gives every program that links it `-ffunction-sections` and `-dead_strip`, and a Windows
 * release link optimises the whole program, while `/DEBUG` turns `/OPT:REF` off.
 */
const KCONF_UPDATE_OWN_PATH: CompiledPathException = {
  component: "kconfig",
  files: [KCONF_UPDATE.windows],
  kinds: ["debug"],
  layer: "kde",
  os: "windows",
  reason:
    "kconf_update's own path, which KConfig::checkUpdate runs only for a program that ships " +
    ".upd files; it is a desktop tool that no program linking the layer runs",
  text: `${PREFIX}/${KCONF_UPDATE.windows}`,
};

export const COMPILED_PATH_EXCEPTIONS: readonly CompiledPathException[] = [
  {
    component: "gettext",
    files: GETTEXT_PROGRAMS,
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "libintl's default locale directory, and the programs' own: gettext built relocatable " +
      "passes it through relocate() before binding a text domain to it",
    text: `${PREFIX}/share/locale`,
  },
  {
    component: "gettext",
    files: GETTEXT_PROGRAMS,
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "the install prefix that relocatable gettext compares with the directory the program " +
      "runs from, to find the prefix it is installed under",
    text: PREFIX,
  },
  {
    component: "gettext",
    files: GETTEXT_PROGRAMS,
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "the program directory that relocatable gettext strips from the program's own path to " +
      "find the prefix it is installed under",
    text: `${PREFIX}/bin`,
  },
  {
    component: "gettext",
    files: ["bin/msgfmt"],
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "where msgfmt looks for the helpers that write C# and .resources catalogs, which it " +
      "passes through relocate() first",
    text: `${PREFIX}/lib`,
  },
  {
    component: "gettext",
    files: ["bin/msgfmt"],
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "where msgfmt looks for the helpers that write C# and .resources catalogs, which it " +
      "passes through relocate() first",
    text: `${PREFIX}/lib/gettext`,
  },
  {
    component: "gettext",
    files: ["bin/msgfmt", "bin/xgettext"],
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "gettext's data directory, which holds the ITS rules the programs read for XML formats, " +
      "passed through relocate() first",
    text: `${PREFIX}/share/gettext`,
  },
  {
    component: "gettext",
    files: ["bin/msgen", "bin/msgfilter", "bin/msgmerge", "bin/xgettext"],
    kinds: EVERY_KIND,
    layer: "base",
    os: "macos",
    reason:
      "the directory of the programs' colouring styles, under gettext's data directory, passed " +
      "through relocate() first",
    text: `${PREFIX}/share/gettext/styles`,
  },
  kconfUpdateLibrary("macos"),
  kconfUpdateLibrary("windows"),
  KCONF_UPDATE_OWN_PATH,
];

/**
 * The layer, its components, and the operating system and kind of variant a build is for, and its
 * prefix.
 */
export interface ExceptionScope {
  /** The names of the components the layer was built from. */
  readonly components: readonly string[];
  readonly kind: Kind;
  readonly layer: LayerName;
  readonly os: Os;
  readonly prefix: string;
}

/** Whether an exception is for builds of the scope's layer, operating system and kind. */
const isForBuild = (exception: CompiledPathException, where: ExceptionScope): boolean =>
  exception.layer === where.layer &&
  exception.os === where.os &&
  exception.kinds.includes(where.kind);

/** Whether an exception covers a string a file of the layer holds. */
const covers = (
  exception: CompiledPathException,
  where: ExceptionScope,
  found: BuildPath,
): boolean =>
  isForBuild(exception, where) &&
  exception.files.includes(found.file) &&
  namesOf(where.prefix).some((prefix) => exception.text.replace(PREFIX, prefix) === found.needle);

/** A listed string in a listed file that the build did not find there. */
export interface UnusedException {
  readonly file: string;
  readonly text: string;
}

/**
 * The strings found, split into those an exception covers and those it does not, and each file
 * of an exception of the build's layer, operating system, kind and components in which its
 * string was not found: a program that no longer holds the string, or was renamed, leaves its
 * entry behind, and the list would go stale.
 */
export const splitByExceptions = (
  found: readonly BuildPath[],
  where: ExceptionScope,
  exceptions: readonly CompiledPathException[] = COMPILED_PATH_EXCEPTIONS,
): Readonly<{
  refused: BuildPath[];
  tolerated: BuildPath[];
  unused: UnusedException[];
}> => {
  const isCovered = (entry: BuildPath): boolean =>
    exceptions.some((exception) => covers(exception, where, entry));
  const isInScope = (exception: CompiledPathException): boolean =>
    isForBuild(exception, where) && where.components.includes(exception.component);
  const unused = exceptions
    .filter((exception) => isInScope(exception))
    .flatMap((exception) =>
      exception.files
        .filter(
          (file) => !found.some((entry) => entry.file === file && covers(exception, where, entry)),
        )
        .map((file) => ({ file, text: exception.text })),
    );
  return {
    refused: found.filter((entry) => !isCovered(entry)),
    tolerated: found.filter((entry) => isCovered(entry)),
    unused,
  };
};
