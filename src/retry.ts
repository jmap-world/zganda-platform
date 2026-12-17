// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Trying a step that uses the network again after it fails. Registries, package archives and
 * download hosts now and then answer a server error, or refuse the connection, for a minute or
 * two, and a job that stopped at the first failure would lose hours of work. Compilation is never
 * passed through here: a real failure would take several times as long to report.
 */

import { CommandFailedError, RefusalError, type RunOptions, messageOf, run } from "./lib";
import { sleep as bunSleep } from "bun";
import process from "node:process";

export interface RetryOptions {
  /** How many attempts are made in all; 4 unless given. */
  readonly tries?: number;
  /** The wait before the second attempt, doubled after each later failure; 30 s unless given. */
  readonly firstWaitMs?: number;
  /** Whether an error may go away when the step runs again; every error unless given. */
  readonly retryable?: (error: unknown) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

const TRIES = 4;
const FIRST_WAIT_MS = 30_000;
const DOUBLE = 2;
const ONE = 1;
const MS_PER_SECOND = 1000;

const everyError = (): boolean => true;

/**
 * Runs `attempt` until it succeeds, waiting longer after each failure. An error that `retryable`
 * rejects is thrown at once, as it is. When the last attempt fails, the refusal names `what` and
 * that attempt's error. Each failure that is tried again is reported on stderr, so a job's log
 * shows why it took longer.
 */
export const retrying = async <Result>(
  what: string,
  attempt: () => Promise<Result>,
  options: Readonly<RetryOptions> = {},
): Promise<Result> => {
  const {
    tries = TRIES,
    firstWaitMs = FIRST_WAIT_MS,
    retryable = everyError,
    sleep = bunSleep,
  } = options;
  const from = async (tried: number, waitMs: number): Promise<Result> => {
    try {
      const result = await attempt();
      return result;
    } catch (error) {
      if (!retryable(error)) {
        throw error;
      }
      if (tried >= tries) {
        throw new RefusalError(
          `${what} failed ${String(tried)} times; the last time: ${messageOf(error)}`,
          { cause: error },
        );
      }
      process.stderr.write(
        `${what} failed (${messageOf(error)}); trying again in ${String(waitMs / MS_PER_SECOND)} s\n`,
      );
      await sleep(waitMs);
      return from(tried + ONE, waitMs * DOUBLE);
    }
  };
  const result = await from(ONE, firstWaitMs);
  return result;
};

/** `options`, retrying only the errors `retryable` accepts unless `options` names its own test. */
export const retryingOnly = (
  retryable: (error: unknown) => boolean,
  options: Readonly<RetryOptions> = {},
): RetryOptions => {
  const chosen: RetryOptions = { retryable };
  return Object.assign(chosen, options);
};

/** Where `runRetrying` runs its command, and how it retries. */
export interface RunRetryingOptions {
  readonly run?: RunOptions;
  /** How it retries; unless `retryable` is given, only a command that ran and failed is. */
  readonly retry?: Readonly<RetryOptions> | undefined;
}

const isCommandFailure = (error: unknown): boolean => error instanceof CommandFailedError;

/**
 * Runs a command that uses the network, and runs it again when it exits with an error. A command
 * that cannot start is refused at once: running it again cannot install it.
 */
export const runRetrying = async (
  what: string,
  cmd: readonly string[],
  options: Readonly<RunRetryingOptions> = {},
): Promise<string> => {
  const output = await retrying(
    what,
    async () => {
      const printed = await run(cmd, options.run);
      return printed;
    },
    retryingOnly(isCommandFailure, options.retry),
  );
  return output;
};
