// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { inOrder } from "../lib";
import { parseSmokeOutput } from "./smoke";
import process from "node:process";
import { spawn } from "bun";

/**
 * Runs the smoke program's desktop checks, each in a process of its own, since Qt reads the
 * desktop, the platform theme and the user's configuration when it starts, and judges each by
 * what it printed.
 */

const NONE = 0;
const LINE_BREAK = /\r?\n/u;
const READING = /^reading (?<check>\S+) (?<value>.*)$/u;
/**
 * How long one check may run. The program bounds each wait of its own; this ends a run that
 * hangs anywhere else.
 */
const CHECK_MS = 120_000;
const MS_PER_SECOND = 1000;
/**
 * The signal that ends a check at its time limit. The program never sends it to itself, and a
 * crash ends it with another signal or an exit code, so this signal alone means the limit passed.
 */
const TIMEOUT_SIGNAL = "SIGTERM";

/** What each check reported, by check: the lines `reading <check> <value>` of its output. */
export const readingsOf = (printed: string): Record<string, string> => {
  const readings: Record<string, string> = {};
  for (const line of printed.split(LINE_BREAK)) {
    const { groups: { check = "", value = "" } = {} } = READING.exec(line) ?? {};
    if (check !== "") {
      readings[check] = value;
    }
  }
  return readings;
};

/** One check's outcome: the reason it failed, empty when it passed. */
export interface Outcome {
  readonly check: string;
  readonly reason: string;
}

/** What a check printed, and how its process ended. */
interface Ran {
  readonly check: string;
  readonly printed: string;
  readonly code: number;
  /** The signal that ended the process, empty when it exited on its own. */
  readonly signal: string;
}

/** The reason a check failed when a signal ended its process. */
const signalled = (signal: string): string => {
  if (signal === TIMEOUT_SIGNAL) {
    return `stopped after ${String(CHECK_MS / MS_PER_SECOND)} s`;
  }
  return `the program was killed by ${signal}`;
};

/** The reason a check's process failed, from what it printed and how it ended; empty when none. */
const failureOf = (ran: Ran): string => {
  const { failed, passed } = parseSmokeOutput(ran.printed);
  const [failure] = failed;
  if (failure) {
    return failure.reason;
  }
  if (ran.signal !== "") {
    return signalled(ran.signal);
  }
  if (ran.code !== NONE || !passed.includes(ran.check)) {
    return `the program exited with ${String(ran.code)}`;
  }
  return "";
};

/** A check's outcome from its output, its reading compared with the one required, if any. */
const outcomeOf = (ran: Ran, required: Readonly<Record<string, string>>): Outcome => {
  const { check } = ran;
  const failure = failureOf(ran);
  const { [check]: want = "" } = required;
  const { [check]: got = "nothing" } = readingsOf(ran.printed);
  if (failure === "" && want !== "" && got !== want) {
    return { check, reason: `read ${got}, not ${want}` };
  }
  return { check, reason: failure };
};

/** The program, the environment of its checks, and the readings they must give. */
export interface CheckRun {
  readonly program: string;
  readonly env: Readonly<Record<string, string>>;
  readonly required: Readonly<Record<string, string>>;
  /** How the session is named in each outcome printed. */
  readonly named: string;
}

const runCheck = async (run: CheckRun, check: string): Promise<Ran> => {
  const child = spawn({
    cmd: [run.program, check],
    env: Object.fromEntries(Object.entries(run.env)),
    killSignal: TIMEOUT_SIGNAL,
    stderr: "inherit",
    stdout: "pipe",
    timeout: CHECK_MS,
  });
  const [printed, code] = await Promise.all([child.stdout.text(), child.exited]);
  return { check, code, printed, signal: String(child.signalCode ?? "") };
};

/** Runs each check in turn, prints each outcome, and returns the failures. */
export const runChecks = async (run: CheckRun, checks: readonly string[]): Promise<Outcome[]> => {
  const failed: Outcome[] = [];
  const runs = inOrder(checks, async (check) => {
    const ran = await runCheck(run, check);
    return ran;
  });
  for await (const ran of runs) {
    const outcome = outcomeOf(ran, run.required);
    if (outcome.reason === "") {
      process.stdout.write(`ok ${outcome.check} (${run.named})\n`);
    } else {
      process.stdout.write(`FAIL ${outcome.check} (${run.named}): ${outcome.reason}\n`);
      failed.push(outcome);
    }
  }
  return failed;
};
