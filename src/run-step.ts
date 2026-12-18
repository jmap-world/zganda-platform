// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Step } from "./recipes";
import { file } from "bun";
import { hostStepEnv } from "./host-fence";
import process from "node:process";
import { run } from "./lib";

const LOG_LINES = 200;
const NONE = 0;

/** The last `lines` lines of a log. */
export const logTail = (text: string, lines: number = LOG_LINES): string => {
  const all = text.trimEnd().split("\n");
  return `${all.slice(Math.max(all.length - lines, NONE)).join("\n")}\n`;
};

/** Writes text to the standard error, where a failed command's own output went. */
const showOnStderr = (text: string): void => {
  process.stderr.write(text);
};

/**
 * Runs one step, with the directories of the build machine's own package managers taken off PATH
 * as `hostStepEnv` says. When it fails and names a log, the end of that log is shown before the
 * failure: a job that fails keeps no files, and some commands, such as FFmpeg's `configure`,
 * write why they failed only to their log.
 */
export const runStep = async (
  step: Step,
  show: (text: string) => void = showOnStderr,
): Promise<void> => {
  try {
    await run(step.cmd, { cwd: step.cwd, env: hostStepEnv(step.env), showOutput: true });
  } catch (error) {
    if (typeof step.log === "string") {
      const log = file(step.log);
      if (await log.exists()) {
        show(`the end of ${step.log}:\n${logTail(await log.text())}`);
      }
    }
    throw error;
  }
};
