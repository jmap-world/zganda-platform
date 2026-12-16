// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { env, file, sleep, spawn } from "bun";
import { RefusalError } from "../lib";
import { readFile } from "node:fs/promises";

/**
 * The processes a desktop session starts: each with its output in a file, waited for until it is
 * ready, never for a fixed time, and stopped within a bound.
 */

/** How long a compositor or the mock portal may take to be ready before the session fails. */
const READY_MS = 30_000;
/** How often readiness is asked again while waiting for it. */
const POLL_MS = 50;
/** How long a process may take to end after SIGTERM before it is sent SIGKILL. */
const STOP_MS = 10_000;

/** Variables of the job's own environment that would change what Qt chooses, never passed on. */
const QT_CHOICES: ReadonlySet<string> = new Set([
  "DESKTOP_SESSION",
  "DISPLAY",
  "GNOME_DESKTOP_SESSION_ID",
  "KDE_FULL_SESSION",
  "QT_QPA_PLATFORMTHEME",
  "QT_WAYLAND_DECORATION",
  "QT_WAYLAND_DISABLE_WINDOWDECORATION",
  "SNAP",
  "WAYLAND_DISPLAY",
  "XDG_CURRENT_DESKTOP",
]);

/** The job's environment without the variables that would change what Qt chooses. */
export const cleanEnv = (): Record<string, string> => {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string" && !QT_CHOICES.has(name)) {
      kept[name] = value;
    }
  }
  return kept;
};

/** A process the session started: its name in messages, the file its output goes to. */
export interface Started {
  readonly name: string;
  readonly log: string;
  readonly running: () => boolean;
  readonly stop: () => Promise<void>;
}

/** A process to start: its name in messages, its command, what it adds to the environment. */
export interface Command {
  readonly name: string;
  readonly cmd: readonly string[];
  readonly extra: Readonly<Record<string, string>>;
}

export const startLogged = (command: Command, log: string): Started => {
  const output = file(log);
  const child = spawn({
    cmd: [...command.cmd],
    env: Object.assign(cleanEnv(), command.extra),
    stderr: output,
    stdout: output,
  });
  return {
    log,
    name: command.name,
    running: () => child.exitCode === null && child.signalCode === null,
    stop: async (): Promise<void> => {
      child.kill("SIGTERM");
      const ended = await Promise.race([
        child.exited.then(() => true),
        sleep(STOP_MS).then(() => false),
      ]);
      if (!ended) {
        child.kill("SIGKILL");
        await child.exited;
      }
    },
  };
};

/** The output a process left in its log, or nothing when there is none. */
const logOf = async (started: Started): Promise<string> => {
  const output = await readFile(started.log, "utf8").catch(() => "");
  return output;
};

/** What a session waits for, and what it says when the wait fails. */
interface Wait {
  readonly ready: () => Promise<boolean>;
  readonly what: string;
  readonly started: Started;
  readonly deadline: number;
}

/**
 * Asks `ready` again until it holds, and fails, naming what did not happen and showing the
 * process's output, when the process ends first or the limit passes.
 */
const waitUntil = async (wait: Wait): Promise<void> => {
  if (await wait.ready()) {
    return;
  }
  if (!wait.started.running() || Date.now() > wait.deadline) {
    throw new RefusalError(
      `${wait.what}; ${wait.started.name} printed:\n${await logOf(wait.started)}`,
    );
  }
  await sleep(POLL_MS);
  await waitUntil(wait);
};

/**
 * Waits until `ready` holds, and stops the process when the wait fails, so that a process which
 * never became ready is not left running: nothing else holds it yet.
 */
export const waitFor = async (
  ready: () => Promise<boolean>,
  what: string,
  started: Started,
): Promise<void> => {
  try {
    await waitUntil({ deadline: Date.now() + READY_MS, ready, started, what });
  } catch (error) {
    await started.stop();
    throw error;
  }
};

/** Ends each process the session started, and waits for it. */
export const stopAll = async (started: readonly Started[]): Promise<void> => {
  await Promise.all(
    started.map(async ({ stop }) => {
      await stop();
    }),
  );
};

/** The output of each process the session started, under its name. */
export const logsOf = async (started: readonly Started[]): Promise<string> => {
  const outputs = await Promise.all(
    started.map(async (each) => `--- ${each.name}:\n${await logOf(each)}`),
  );
  return outputs.join("\n");
};
