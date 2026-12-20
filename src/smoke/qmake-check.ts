// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type Variant } from "../platform";
import { env, spawn } from "bun";
import { HOST_DIR } from "../recipes/qt";
import { RefusalError } from "../lib";
import { join } from "node:path/posix";
import { qmakeOf } from "./probe";

/**
 * Asks the variant's qmake for Qt's version before cargo runs, the way CXX-Qt asks it: with an
 * empty environment, and on Windows through cmd.exe, as Rust's standard library runs a batch
 * file. The host's qmake is asked too, by itself, so that a failure names the part that failed:
 * the wrapper or the program it runs. CXX-Qt reports neither the exit code nor the output.
 */

const NONE = 0;
const SUCCESS = 0;
const QUERY = ["-query", "QT_VERSION"] as const;
/** What CXX-Qt reads from qmake: a version of three numbers. */
const VERSION = /^\d+\.\d+\.\d+$/u;

/** What a program printed and returned. */
export interface Answer {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const answerOf = async (
  cmd: readonly string[],
  windowsVerbatimArguments: boolean,
): Promise<Answer> => {
  const child = spawn({
    cmd: [...cmd],
    env: {},
    stderr: "pipe",
    stdout: "pipe",
    windowsVerbatimArguments,
  });
  const [stdout, stderr, code] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  return { code, stderr, stdout };
};

/** The cmd.exe of the system directory, which Rust's standard library runs a batch file with. */
const cmdExe = (): string => {
  const root = env["SystemRoot"];
  if (typeof root !== "string" || root === "") {
    throw new RefusalError("`SystemRoot` is not set: cmd.exe cannot be found without it");
  }
  return `${root}\\System32\\cmd.exe`;
};

/**
 * Runs a batch file with an empty environment by the command line Rust's standard library
 * gives cmd.exe for it: the script's path in quotes, and the whole command in a second pair of
 * quotes, which cmd.exe strips. The line is passed as it is, since any other quoting changes how
 * cmd.exe reads it.
 */
export const runBatch = async (script: string, args: readonly string[]): Promise<Answer> => {
  const line = `""${script}" ${args.join(" ")}"`;
  const answer = await answerOf([cmdExe(), "/e:ON", "/v:OFF", "/d", "/c", line], true);
  return answer;
};

/** What is wrong with one answer to `-query QT_VERSION` of a program `name`d: none, or one. */
export const qmakeFindings = (name: string, answer: Answer): string[] => {
  if (answer.code === SUCCESS && VERSION.test(answer.stdout.trim())) {
    return [];
  }
  return [
    `${name} exited with ${answer.code}, printing ${JSON.stringify(answer.stdout)} and ${JSON.stringify(answer.stderr)} to stderr`,
  ];
};

/** Refuses a Windows variant whose qmake does not tell CXX-Qt Qt's version. */
export const checkQmake = async (variant: Variant, dir: string): Promise<void> => {
  if (PLATFORMS[variant.platform].os !== "windows") {
    return;
  }
  const wrapper = qmakeOf(variant, dir);
  const host = join(dir, HOST_DIR, "bin", "qmake.exe").replaceAll("/", "\\");
  const findings = [
    ...qmakeFindings(wrapper, await runBatch(wrapper, QUERY)),
    ...qmakeFindings(host, await answerOf([host, ...QUERY], false)),
  ];
  if (findings.length > NONE) {
    throw new RefusalError(
      `qmake does not give Qt's version with an empty environment, as CXX-Qt asks it: ${findings.join("; ")}`,
    );
  }
};
