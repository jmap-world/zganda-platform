// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { retrying } from "../src/retry";

const FIRST_WAIT_MS = 1000;
const DOUBLE = 2;
const ONCE = 1;
const TWICE = 2;
const THREE_TIMES = 3;
const DEFAULT_TRIES = 5;
const DEFAULT_FIRST_WAIT_MS = 30_000;

/** An attempt that fails a number of times, then returns its value, counting its calls. */
interface Flaky<Value> {
  readonly attempt: () => Promise<Value>;
  readonly calls: () => number;
}

/** A `sleep` that returns at once and records each wait it was asked for. */
interface RecordedSleep {
  readonly sleep: (ms: number) => Promise<void>;
  readonly waits: number[];
}

const hostGone = (): Error => new Error("the host went away");

const failingFirst = <Value>(
  failures: number,
  value: Value,
  error: () => Error = hostGone,
): Flaky<Value> => {
  let calls = 0;
  return {
    attempt: async (): Promise<Value> => {
      calls += ONCE;
      await Promise.resolve();
      if (calls <= failures) {
        throw error();
      }
      return value;
    },
    calls: (): number => calls,
  };
};

const recordedSleep = (): RecordedSleep => {
  const waits: number[] = [];
  return {
    sleep: async (ms: number): Promise<void> => {
      waits.push(ms);
      await Promise.resolve();
    },
    waits,
  };
};

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

test("an attempt that fails twice then succeeds returns its value after two growing waits", async () => {
  const { attempt, calls } = failingFirst(TWICE, "fetched");
  const { sleep, waits } = recordedSleep();
  const value = await retrying("fetching", attempt, { firstWaitMs: FIRST_WAIT_MS, sleep });
  expect(value).toBe("fetched");
  expect(calls()).toBe(THREE_TIMES);
  expect(waits).toEqual([FIRST_WAIT_MS, FIRST_WAIT_MS * DOUBLE]);
});

test("an attempt that always fails is refused after the last try, naming it and its error", async () => {
  const { attempt, calls } = failingFirst(Infinity, "never");
  const { sleep, waits } = recordedSleep();
  const error = await rejection(
    retrying("pushing the layer", attempt, {
      firstWaitMs: FIRST_WAIT_MS,
      sleep,
      tries: THREE_TIMES,
    }),
  );
  expect(calls()).toBe(THREE_TIMES);
  expect(waits).toHaveLength(THREE_TIMES - ONCE);
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("pushing the layer"));
  expect(error).toHaveProperty("message", expect.stringContaining("the host went away"));
});

test("an error that a retry cannot change is thrown at once, as it is", async () => {
  const mismatch = new RefusalError("the archive has another sha256");
  const { attempt, calls } = failingFirst(ONCE, "never", () => mismatch);
  const { sleep, waits } = recordedSleep();
  const error = await rejection(
    retrying("downloading", attempt, {
      retryable: (thrown) => thrown !== mismatch,
      sleep,
    }),
  );
  expect(error).toBe(mismatch);
  expect(calls()).toBe(ONCE);
  expect(waits).toEqual([]);
});

test("five tries, thirty seconds apart and doubling, unless told otherwise", async () => {
  const { attempt, calls } = failingFirst(Infinity, "never");
  const { sleep, waits } = recordedSleep();
  await rejection(retrying("reading", attempt, { sleep }));
  expect(calls()).toBe(DEFAULT_TRIES);
  expect(waits).toEqual([
    DEFAULT_FIRST_WAIT_MS,
    DEFAULT_FIRST_WAIT_MS * DOUBLE,
    DEFAULT_FIRST_WAIT_MS * DOUBLE * DOUBLE,
    DEFAULT_FIRST_WAIT_MS * DOUBLE * DOUBLE * DOUBLE,
  ]);
});

/** An error that carries the wait a server asked for, as a Retry-After header gives it. */
const askingFor =
  (retryAfterMs: number): (() => Error) =>
  () =>
    Object.assign(new Error("too many requests"), { retryAfterMs });

const ASKED_MS = 90_000;
const LONGEST_WAIT_MS = 300_000;
const TOO_LONG_MS = 3_600_000;

test("a failure that asks for a longer wait is given it, and the waits after grow as before", async () => {
  const { attempt } = failingFirst(TWICE, "fetched", askingFor(ASKED_MS));
  const { sleep, waits } = recordedSleep();
  await retrying("fetching", attempt, { firstWaitMs: FIRST_WAIT_MS, sleep });
  expect(waits).toEqual([ASKED_MS, ASKED_MS]);
});

test("a failure that asks for a shorter wait than the next one does not shorten it", async () => {
  const { attempt } = failingFirst(ONCE, "fetched", askingFor(FIRST_WAIT_MS));
  const { sleep, waits } = recordedSleep();
  await retrying("fetching", attempt, { firstWaitMs: ASKED_MS, sleep });
  expect(waits).toEqual([ASKED_MS]);
});

test("a wait asked for beyond five minutes is cut to five minutes", async () => {
  const { attempt } = failingFirst(ONCE, "fetched", askingFor(TOO_LONG_MS));
  const { sleep, waits } = recordedSleep();
  await retrying("fetching", attempt, { firstWaitMs: FIRST_WAIT_MS, sleep });
  expect(waits).toEqual([LONGEST_WAIT_MS]);
});
