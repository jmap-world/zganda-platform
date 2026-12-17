// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, env, spawn } from "bun";
import { CommandFailedError } from "./command-failed";
import { RefusalError } from "./refusal-error";
import { open } from "node:fs/promises";
import process from "node:process";

export { CommandFailedError } from "./command-failed";
export { RefusalError } from "./refusal-error";

const SUCCESS = 0;
/** The file descriptor of standard error, which a child writes its standard output to. */
const STDERR_FD = 2;
/** How much of a file is hashed at a time. */
const HASH_CHUNK = 1_048_576;
const NO_OFFSET = 0;

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Passes the command's standard output on to our standard error instead of returning it: a
   * build prints far more than is worth holding in memory, and its progress is what a failed
   * job's log needs. It goes to standard error because a command of ours may have its standard
   * output captured as a result, such as a step's output file, which a tool's progress would
   * corrupt.
   */
  readonly showOutput?: boolean;
}

/**
 * Runs a command, directly and not through a shell, so that a name such as `rm` is the system's
 * tool and not a shell builtin. Returns its standard output, unless `showOutput` passes it on to
 * our standard error.
 * What the command writes to its error stream is passed on to ours, so a failing tool's own
 * message is seen. A command that cannot start, or that exits with a non-zero code, is refused
 * with an error naming it.
 */
export const run = async (cmd: readonly string[], opts: RunOptions = {}): Promise<string> => {
  const name = cmd.join(" ");
  const environment = Object.fromEntries([
    ...Object.entries(env),
    ...Object.entries(opts.env ?? {}),
  ]);
  const finished = async (): Promise<{ code: number; stdout: string }> => {
    const cwd = opts.cwd ?? process.cwd();
    if (opts.showOutput === true) {
      const shown = spawn({
        cmd: [...cmd],
        cwd,
        env: environment,
        stderr: "inherit",
        stdout: STDERR_FD,
      });
      return { code: await shown.exited, stdout: "" };
    }
    const child = spawn({
      cmd: [...cmd],
      cwd,
      env: environment,
      stderr: "inherit",
      stdout: "pipe",
    });
    const [stdout, code] = await Promise.all([child.stdout.text(), child.exited]);
    return { code, stdout };
  };
  const { code, stdout } = await finished().catch((error: unknown) => {
    throw new RefusalError(`could not start \`${name}\`: install the tool or fix the path`, {
      cause: error,
    });
  });
  if (code !== SUCCESS) {
    throw new CommandFailedError(
      `\`${name}\` failed (exit ${String(code)}): read its output above`,
    );
  }
  return stdout;
};

/**
 * The SHA-256 of a file's bytes, as lowercase hexadecimal. Chunks are hashed as they arrive: a
 * release archive of over a gigabyte must not be held in memory, and one read of more than 2 GB
 * fails. The file is closed before the sum is returned, not when its stream is collected, so
 * that a caller hashing a few files at a time holds no more open than that.
 */
export const sha256File = async (path: string): Promise<string> => {
  const hasher = new CryptoHasher("sha256");
  const handle = await open(path);
  const buffer = new Uint8Array(HASH_CHUNK);
  /** Hashes what is left of the file, one buffer at a time. */
  const hashRest = async (): Promise<void> => {
    const { bytesRead } = await handle.read(buffer, NO_OFFSET, HASH_CHUNK);
    if (bytesRead === NO_OFFSET) {
      return;
    }
    hasher.update(buffer.subarray(NO_OFFSET, bytesRead));
    await hashRest();
  };
  try {
    await hashRest();
  } finally {
    await handle.close();
  }
  return hasher.digest("hex");
};

/**
 * The results of `step` on each item, each step started only once the one before has finished,
 * for a `for await` loop. A tar archive is written in order, and a chain of tens of thousands of
 * promises built up front would hold every step at once.
 */
export const inOrder = async function* inOrder<Item, Result>(
  items: readonly Item[],
  step: (item: Item) => Promise<Result>,
): AsyncGenerator<Result> {
  for (const item of items) {
    yield step(item);
  }
};

const FIRST = 0;
const ONE = 1;

/** Whether an error says that a path does not exist. */
export const isNotFound = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * The results of `step` on each item, in the order of the items, with at most `size` steps
 * running at once, which must be at least 1: a step that reads a file or starts a process holds
 * a descriptor or a process while it runs, and a layer can add thousands of files.
 */
export const mapInBatches = async <Item, Result>(
  items: readonly Item[],
  size: number,
  step: (item: Item) => Promise<Result>,
): Promise<Result[]> => {
  if (!Number.isSafeInteger(size) || size < ONE) {
    throw new RangeError(`the batch size must be a whole number of at least 1, not ${size}`);
  }
  const starts = [...items.keys()].filter((index) => index % size === FIRST);
  const results: Result[] = [];
  const batches = inOrder(starts, async (start) => {
    const batch = items.slice(start, start + size);
    const done = await Promise.all(
      batch.map(async (item) => {
        const result = await step(item);
        return result;
      }),
    );
    return done;
  });
  for await (const done of batches) {
    results.push(...done);
  }
  return results;
};

/** The message of an error, for a refusal that wraps it. */
export const messageOf = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

/**
 * Runs `step` on each item, each started only once the one before has finished: each builds on
 * what the one before it left.
 */
export const eachInOrder = async <Item extends object>(
  items: readonly Item[],
  step: (item: Item) => Promise<void>,
): Promise<void> => {
  const [first, ...rest] = items;
  if (first) {
    await step(first);
    await eachInOrder(rest, step);
  }
};

const INDENT = 2;

/** A `JSON.stringify` replacer that changes nothing, so that an indent can follow it. */
const asIs = (_key: string, value: unknown): unknown => value;

/** A value as JSON with two spaces of indent and a final newline, the form records are written in. */
export const jsonText = (value: unknown): string => `${JSON.stringify(value, asIs, INDENT)}\n`;

/** Whether a path starts with one of the given starts. */
export const startsWithAny = (path: string, starts: readonly string[]): boolean =>
  starts.some((start) => path.startsWith(start));
