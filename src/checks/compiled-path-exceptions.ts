// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildPath } from "./relocatable";
import type { LayerName } from "../layer-names";
import type { Os } from "../platform";

/**
 * The strings that hold the build's prefix and that a binary may still carry, each in the files
 * named and nowhere else. Every one is a directory that a relocatable program or library rewrites
 * at run time: it finds where it is installed, and replaces the prefix it was built with by that
 * directory before it opens anything. The string is the key of that rewrite, not a path it opens.
 * Any other string that holds a path of the build machine is still refused.
 */
export interface CompiledPathException {
  /** The whole string, with `{prefix}` for the prefix the layer was built in. */
  readonly text: string;
  readonly layer: LayerName;
  /** The component the files come from; its entry can go stale only in a build that holds it. */
  readonly component: string;
  /** The operating system whose build holds the string; a build for another is not given it. */
  readonly os: Os;
  /** The files that may hold it, by path relative to the prefix. */
  readonly files: readonly string[];
  readonly reason: string;
}

const PREFIX = "{prefix}";
/** The programs of gettext the base layer keeps; each links the libintl built with them. */
const GETTEXT_PROGRAMS = ["bin/msgfmt", "bin/msgmerge"];

export const COMPILED_PATH_EXCEPTIONS: readonly CompiledPathException[] = [
  {
    component: "gettext",
    files: GETTEXT_PROGRAMS,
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
    layer: "base",
    os: "macos",
    reason:
      "where msgfmt looks for the helpers that write C# and .resources catalogs, which it " +
      "passes through relocate() first",
    text: `${PREFIX}/lib/gettext`,
  },
  {
    component: "gettext",
    files: ["bin/msgfmt"],
    layer: "base",
    os: "macos",
    reason:
      "gettext's data directory, which holds the ITS rules msgfmt reads for XML formats, " +
      "passed through relocate() first",
    text: `${PREFIX}/share/gettext`,
  },
  {
    component: "gettext",
    files: ["bin/msgmerge"],
    layer: "base",
    os: "macos",
    reason:
      "the directory of msgmerge's colouring styles, under gettext's data directory, passed " +
      "through relocate() first",
    text: `${PREFIX}/share/gettext/styles`,
  },
];

/** The layer, its components and the operating system a build is for, and its prefix. */
export interface ExceptionScope {
  /** The names of the components the layer was built from. */
  readonly components: readonly string[];
  readonly layer: LayerName;
  readonly os: Os;
  readonly prefix: string;
}

/** Whether an exception covers a string a file of the layer holds. */
const covers = (
  exception: CompiledPathException,
  where: ExceptionScope,
  found: BuildPath,
): boolean =>
  exception.layer === where.layer &&
  exception.os === where.os &&
  exception.files.includes(found.file) &&
  exception.text.replace(PREFIX, where.prefix) === found.needle;

/** A listed string in a listed file that the build did not find there. */
export interface UnusedException {
  readonly file: string;
  readonly text: string;
}

/**
 * The strings found, split into those an exception covers and those it does not, and each file
 * of an exception of the build's layer, operating system and components in which its string was
 * not found: a program that no longer holds the string, or was renamed, leaves its entry behind,
 * and the list would go stale.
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
    exception.layer === where.layer &&
    exception.os === where.os &&
    where.components.includes(exception.component);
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
