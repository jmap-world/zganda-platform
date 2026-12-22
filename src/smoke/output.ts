// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * What the smoke program prints: passed on while it runs, then read for the result of each check.
 */

const NONE = 0;
const FIRST = 0;
const LINE_BREAK = /\r?\n/u;
const PASSED = /^ok (?<check>\S+)$/u;
const STARTED = /^run (?<check>[^:\s]+)(?:: (?<file>.*))?$/u;
const ENDED = /^ended (?<status>.*)$/u;
const FAILED = /^FAIL (?<check>[^:\s]+): (?<reason>.*)$/u;
/** Printed once every check asked for has its result. */
const DONE = "done";

/** A check that failed, or `all` for the program as a whole, and why. */
interface Failure {
  readonly check: string;
  readonly reason: string;
}

/**
 * What the smoke program printed: the checks that passed, and those that failed and why. A check
 * that was started and has no result failed, whatever the program's exit code: a library may end
 * the process, even with 0. A program that stopped at another point failed as `all`.
 */
export interface SmokeResults {
  readonly passed: readonly string[];
  readonly failed: readonly Failure[];
}

/** The results the program printed itself. */
const reported = (lines: readonly string[]): SmokeResults => {
  const failures: Failure[] = [];
  const passes: string[] = [];
  for (const line of lines) {
    const { groups: { check: passed = "" } = {} } = PASSED.exec(line) ?? {};
    if (passed !== "") {
      passes.push(passed);
    }
    const { groups: { check: failed = "", reason = "" } = {} } = FAILED.exec(line) ?? {};
    if (failed !== "") {
      failures.push({ check: failed, reason });
    }
  }
  return { failed: failures, passed: passes };
};

/** Each check the program started, and the last file it named, or none. */
const startedChecks = (lines: readonly string[]): Map<string, string> => {
  const started = new Map<string, string>();
  for (const line of lines) {
    const { groups: { check = "", file = "" } = {} } = STARTED.exec(line) ?? {};
    if (check !== "") {
      started.set(check, file);
    }
  }
  return started;
};

/** How the program ended: with the status it printed, when it did not exit by itself. */
const endOf = (lines: readonly string[]): string => {
  const line = lines.find((entry) => ENDED.test(entry)) ?? "";
  const { groups: { status = "" } = {} } = ENDED.exec(line) ?? {};
  if (status === "") {
    return "the program ended";
  }
  return `the program ended with ${status}`;
};

/** The failure of each check that was started and has no result. */
const unfinished = (
  lines: readonly string[],
  { failed, passed }: Readonly<SmokeResults>,
): readonly Failure[] => {
  const finished = new Set([...passed, ...failed.map(({ check }) => check)]);
  return [...startedChecks(lines)]
    .filter((entry: readonly [string, string]) => !finished.has(entry[FIRST]))
    .map((entry: readonly [string, string]) => {
      const [check, file] = entry;
      if (file === "") {
        return { check, reason: `${endOf(lines)} before the check had finished` };
      }
      return { check, reason: `${endOf(lines)} while it decoded ${file}` };
    });
};

/** The failure of a program that stopped while no check ran, or ran none, or no failure. */
const stoppedOutside = (
  lines: readonly string[],
  { failed, passed }: Readonly<SmokeResults>,
): readonly Failure[] => {
  if (!lines.includes(DONE)) {
    return [{ check: "all", reason: `${endOf(lines)} before every check had run` }];
  }
  if (lines.some((line) => ENDED.test(line))) {
    return [{ check: "all", reason: `${endOf(lines)} after the checks` }];
  }
  if (passed.length + failed.length === NONE) {
    return [{ check: "all", reason: "the program ran no check" }];
  }
  return [];
};

/** The results in the program's output; its other lines are Qt's messages, and are left out. */
export const parseSmokeOutput = (printed: string): SmokeResults => {
  const lines = printed.split(LINE_BREAK);
  const results = reported(lines);
  let stopped = unfinished(lines, results);
  if (stopped.length === NONE) {
    stopped = stoppedOutside(lines, results);
  }
  return { failed: [...results.failed, ...stopped], passed: results.passed };
};

/**
 * Passes a program's output on as it arrives, so that the log of a program that hangs shows how
 * far it came, and returns all of it.
 */
export const relay = async (
  output: Readonly<AsyncIterable<string>>,
  write: (text: string) => unknown,
): Promise<string> => {
  let all = "";
  for await (const text of output) {
    write(text);
    all += text;
  }
  return all;
};
