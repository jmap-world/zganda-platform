// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Writes a Meson native file that names the command for one program. Meson runs a script it finds
 * on PATH through the interpreter its first line names, looked up on PATH by name; a build whose
 * PATH holds no such interpreter gives Meson the interpreter and the script by path instead, as
 * the native file's `[binaries]` entry for the script's name. The paths are written into it when the build runs,
 * from the one place that names the build's directories.
 *
 * Usage: bun src/meson-native.ts <file> <name> <program> [<argument>...]
 */

import { RefusalError, messageOf } from "./lib";
import { file } from "bun";
import process from "node:process";

const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const LEAST_ARGUMENTS = 3;

/** A Meson string: in single quotes, with backslashes and single quotes escaped. */
const mesonString = (text: string): string =>
  `'${text.replaceAll("\\", String.raw`\\`).replaceAll("'", String.raw`\'`)}'`;

/** The text of a native file whose `[binaries]` section runs `name` as `command`. */
export const binariesFile = (name: string, command: readonly string[]): string =>
  `[binaries]\n${name} = [${command.map((part) => mesonString(part)).join(", ")}]\n`;

const main = async (args: readonly string[]): Promise<void> => {
  const [path = "", name = "", ...command] = args;
  if (args.length < LEAST_ARGUMENTS) {
    throw new RefusalError(
      "usage: bun src/meson-native.ts <file> <name> <program> [<argument>...]",
    );
  }
  await file(path).write(binariesFile(name, command));
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(FIRST_ARGUMENT));
  } catch (error) {
    process.stderr.write(`meson-native: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
