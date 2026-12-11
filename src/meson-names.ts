// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Gives the static libraries a Meson project installed the names MSVC's linker looks for. Meson
 * names a static library `libfoo.a` with MSVC too, while the pkg-config file it writes says
 * `-lfoo`, which MSVC reads as `foo.lib`; its `namingscheme` option does not change the name of a
 * static library. Each `libfoo.a` the project installed becomes `foo.lib`, so that its own
 * package files are true.
 *
 * Usage: bun src/meson-names.ts <build directory>
 */

import { RefusalError, messageOf, run } from "./lib";
import { basename, dirname, join } from "node:path/posix";
import { isTable } from "./toml-table";
import process from "node:process";
import { rename } from "node:fs/promises";

const ARCHIVE = /^lib(?<name>.+)\.a$/u;
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const ONE = 1;

/** Each installed `libfoo.a`, with forward slashes, paired with its MSVC name `foo.lib`. */
export const msvcRenames = (
  installed: Readonly<Record<string, string>>,
): (readonly [string, string])[] =>
  Object.values(installed).flatMap((path) => {
    const slashed = path.replaceAll("\\", "/");
    const match = ARCHIVE.exec(basename(slashed));
    if (!match) {
      return [];
    }
    const { name = "" } = match.groups ?? {};
    return [[slashed, join(dirname(slashed), `${name}.lib`)] as const];
  });

/** Renames each static library of `installed`, the output of `meson introspect --installed`. */
export const renameForMsvc = async (installed: Readonly<Record<string, string>>): Promise<void> => {
  await Promise.all(
    msvcRenames(installed).map(async ([from, to]) => {
      await rename(from, to);
    }),
  );
};

const main = async (args: readonly string[]): Promise<void> => {
  if (args.length !== ONE) {
    throw new RefusalError("usage: bun src/meson-names.ts <build directory>");
  }
  const [build = ""] = args;
  const parsed: unknown = JSON.parse(await run(["meson", "introspect", "--installed", build]));
  if (!isTable(parsed) || !Object.values(parsed).every((path) => typeof path === "string")) {
    throw new RefusalError(`meson introspect --installed ${build} gave no map of installed files`);
  }
  await renameForMsvc(
    Object.fromEntries(
      Object.entries(parsed).map(([key, path]: readonly [string, unknown]) => [key, String(path)]),
    ),
  );
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(FIRST_ARGUMENT));
  } catch (error) {
    process.stderr.write(`meson-names: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
