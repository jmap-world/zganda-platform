// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildPath } from "./relocatable";
import type { LayerName } from "../layer-names";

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
  /** The files that may hold it, by path relative to the prefix. */
  readonly files: readonly string[];
  readonly reason: string;
}

const PREFIX = "{prefix}";
/** The programs of gettext the base layer keeps; each links the libintl built with them. */
const GETTEXT_PROGRAMS = ["bin/msgfmt", "bin/msgmerge"];

export const COMPILED_PATH_EXCEPTIONS: readonly CompiledPathException[] = [
  {
    files: GETTEXT_PROGRAMS,
    layer: "base",
    reason:
      "libintl's default locale directory, and the programs' own: gettext built relocatable " +
      "passes it through relocate() before binding a text domain to it",
    text: `${PREFIX}/share/locale`,
  },
  {
    files: GETTEXT_PROGRAMS,
    layer: "base",
    reason:
      "the install prefix that relocatable gettext compares with the directory the program " +
      "runs from, to find the prefix it is installed under",
    text: PREFIX,
  },
  {
    files: GETTEXT_PROGRAMS,
    layer: "base",
    reason:
      "the program directory that relocatable gettext strips from the program's own path to " +
      "find the prefix it is installed under",
    text: `${PREFIX}/bin`,
  },
  {
    files: ["bin/msgfmt"],
    layer: "base",
    reason:
      "where msgfmt looks for the helpers that write C# and .resources catalogs, which it " +
      "passes through relocate() first",
    text: `${PREFIX}/lib`,
  },
  {
    files: ["bin/msgfmt"],
    layer: "base",
    reason:
      "where msgfmt looks for the helpers that write C# and .resources catalogs, which it " +
      "passes through relocate() first",
    text: `${PREFIX}/lib/gettext`,
  },
  {
    files: ["bin/msgfmt"],
    layer: "base",
    reason:
      "gettext's data directory, which holds the ITS rules msgfmt reads for XML formats, " +
      "passed through relocate() first",
    text: `${PREFIX}/share/gettext`,
  },
  {
    files: ["bin/msgmerge"],
    layer: "base",
    reason:
      "the directory of msgmerge's colouring styles, under gettext's data directory, passed " +
      "through relocate() first",
    text: `${PREFIX}/share/gettext/styles`,
  },
];

/** Whether an exception covers a string a file of the layer holds. */
const covers = (
  exception: CompiledPathException,
  where: Readonly<{ layer: LayerName; prefix: string }>,
  found: BuildPath,
): boolean =>
  exception.layer === where.layer &&
  exception.files.includes(found.file) &&
  exception.text.replace(PREFIX, where.prefix) === found.needle;

/** The strings found, split into those an exception covers and those it does not. */
export const splitByExceptions = (
  found: readonly BuildPath[],
  where: Readonly<{ layer: LayerName; prefix: string }>,
  exceptions: readonly CompiledPathException[] = COMPILED_PATH_EXCEPTIONS,
): Readonly<{ refused: BuildPath[]; tolerated: BuildPath[] }> => {
  const isCovered = (entry: BuildPath): boolean =>
    exceptions.some((exception) => covers(exception, where, entry));
  return {
    refused: found.filter((entry) => !isCovered(entry)),
    tolerated: found.filter((entry) => isCovered(entry)),
  };
};
