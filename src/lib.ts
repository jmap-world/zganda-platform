// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { $, CryptoHasher, env, file, stderr, write } from "bun";
import process from "node:process";

const SUCCESS = 0;

/** A refusal the user can act on. The message names the fix. */
export class RefusalError extends Error {
  public override name = "RefusalError";
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Runs a command and returns its standard output. What the command writes to its error stream is
 * passed on to ours, so a failing tool's own message is seen. A command that exits with a non-zero
 * code, or cannot start (the shell reports exit 127), is refused with an error naming it.
 */
export const run = async (cmd: readonly string[], opts: RunOptions = {}): Promise<string> => {
  const environment = Object.fromEntries([
    ...Object.entries(env),
    ...Object.entries(opts.env ?? {}),
  ]);
  const result = await $`${cmd}`
    .cwd(opts.cwd ?? process.cwd())
    .env(environment)
    .nothrow()
    .quiet();
  await write(stderr, result.stderr);
  if (result.exitCode !== SUCCESS) {
    throw new RefusalError(
      `\`${cmd.join(" ")}\` failed (exit ${String(result.exitCode)}): read its output above`,
    );
  }
  return result.stdout.toString();
};

/** The SHA-256 of a file's bytes, as lowercase hexadecimal. */
export const sha256File = async (path: string): Promise<string> => {
  const bytes = await file(path).arrayBuffer();
  return new CryptoHasher("sha256").update(bytes).digest("hex");
};
