// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, mapInBatches, run } from "../lib";
import type { LayerName } from "../pins";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { linkedFormatOf } from "./binary-format";
import process from "node:process";
import { walkTree } from "../tree";

/**
 * An AddressSanitizer variant compiles without `_FORTIFY_SOURCE`: the checked functions it calls
 * in place of `memcpy`, `strcpy` and the rest are not intercepted, so overflows through them go
 * unseen. A package's own build files may add the macro to the variant's flags. Compile lines
 * are not a reliable witness: Autotools writes no compilation database, and some makefiles never
 * print their commands. What the compiler produced is read instead: every archive and binary the
 * layer added is read with `llvm-nm`, and a reference to a checked form, `__<name>_chk`, shows
 * that the code was fortified. Mach-O adds one more leading underscore to every name.
 */
const CHECKED_FORM = /^_?__\w+_chk$/u;
const LINE_BREAK = /\r?\n/u;
const ARCHIVE = ".a";
const NONE = 0;

/** A file of the layer, relative to the prefix, and the checked forms it calls. */
export interface Fortified {
  readonly file: string;
  readonly calls: readonly string[];
}

/** The checked forms among the symbols `llvm-nm` printed, each once, sorted. */
export const checkedFormsIn = (printed: string): string[] =>
  [
    ...new Set(
      printed
        .split(LINE_BREAK)
        .map((line) => line.trim())
        .filter((name) => CHECKED_FORM.test(name)),
    ),
  ].toSorted();

/** Whether a file is an archive or a linked binary, the files whose symbols are read. */
const hasSymbols = async (path: string): Promise<boolean> => {
  if (path.endsWith(ARCHIVE)) {
    return true;
  }
  const format = await linkedFormatOf(path);
  return format !== "none";
};

/** The archives and binaries added under `prefix` since `before` that call a checked form. */
export const findFortified = async (
  prefix: string,
  before: Readonly<Map<string, string>>,
  nm: string,
): Promise<Fortified[]> => {
  const entries = await walkTree(prefix);
  const added = entries.filter(({ kind, path }) => kind === "file" && !before.has(path));
  const found = await mapInBatches(added, availableParallelism(), async ({ path }) => {
    const full = join(prefix, path);
    if (!(await hasSymbols(full))) {
      return [];
    }
    const printed = await run([nm, "--undefined-only", "--just-symbol-name", "--quiet", full]);
    const calls = checkedFormsIn(printed);
    if (calls.length === NONE) {
      return [];
    }
    return [{ calls, file: path }];
  });
  return found.flat();
};

/** Refuses a layer of an AddressSanitizer variant that holds fortified code. */
export const refuseFortified = (layer: LayerName, found: readonly Fortified[]): void => {
  if (found.length > NONE) {
    const named = found.map((entry) => `${entry.file} (${entry.calls.join(", ")})`).join("; ");
    throw new RefusalError(
      `layer \`${layer}\` holds code compiled with _FORTIFY_SOURCE, which AddressSanitizer does not check: ${named}`,
    );
  }
  process.stdout.write(`checked: layer \`${layer}\` holds no code compiled with _FORTIFY_SOURCE\n`);
};
