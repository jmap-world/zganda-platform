// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run } from "../lib";

const LINE_BREAK = /\r?\n/u;
const NONE = 0;
/** How many of the exported symbols a refusal names. */
const NAMED = 5;

/** The names `llvm-nm` prints, one per line, with `--just-symbol-name`: each once, sorted. */
const namesOf = (printed: string): string[] =>
  [
    ...new Set(
      printed
        .split(LINE_BREAK)
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.endsWith(":")),
    ),
  ].toSorted();

/** The external symbols the archives define, as `llvm-nm` reads them, bitcode included. */
export const definedIn = async (nm: string, archives: readonly string[]): Promise<string[]> => {
  const printed = await run([
    nm,
    "--defined-only",
    "--extern-only",
    "--just-symbol-name",
    "--quiet",
    ...archives,
  ]);
  return namesOf(printed);
};

/** The symbols an ELF program defines in its dynamic symbol table, which a shared library sees. */
export const exportedBy = async (nm: string, program: string): Promise<string[]> => {
  const printed = await run([nm, "--dynamic", "--defined-only", "--just-symbol-name", program]);
  return namesOf(printed);
};

/**
 * Refuses a program that exports a symbol of the given archives. A library the process loads
 * later, such as the system's libssl, binds its own references to the first definition it finds,
 * and the program's exported copy comes first, so the two copies would mix.
 */
export const refuseExported = (
  exported: readonly string[],
  defined: readonly string[],
  what: string,
): void => {
  const known = new Set(defined);
  const both = exported.filter((name) => known.has(name)).toSorted();
  if (both.length > NONE) {
    throw new RefusalError(
      `a program linking ${what} exports ${String(both.length)} of its symbols, such as ${both.slice(NONE, NAMED).join(", ")}: hide them with -Wl,--exclude-libs`,
    );
  }
};
