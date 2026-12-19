// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Built, SMOKE_DIR, buildAndCheck } from "./build";
import { PLATFORMS, variantById } from "../platform";
import { RefusalError, messageOf } from "../lib";
import { env, spawn } from "bun";
import { readBelow, unpackBelow } from "../below";
import { checkLayers } from "./variant-layers";
import { join } from "node:path/posix";
import { parseArgs } from "node:util";
import process from "node:process";

/**
 * The smoke test: the program in `smoke/`, built against a variant's layers the way zganda is
 * built, checked as a binary and run. `run` unpacks one variant's layers, builds the program,
 * checks it and runs every check it has.
 */

const USAGE = [
  "usage: bun src/smoke/smoke.ts run --variant <id> --platform-dir <dir> [--layers <layers.json> --artifacts <dir>]",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const LINE_BREAK = /\r?\n/u;
const PASSED = /^ok (?<check>\S+)$/u;
const FAILED = /^FAIL (?<check>[^:\s]+): (?<reason>.*)$/u;
/** What the smoke program printed: the checks that passed, and those that failed and why. */
export interface SmokeResults {
  readonly passed: string[];
  readonly failed: { readonly check: string; readonly reason: string }[];
}

/** The results in the program's output; its other lines are Qt's messages, and are left out. */
export const parseSmokeOutput = (printed: string): SmokeResults => {
  const results: SmokeResults = { failed: [], passed: [] };
  for (const line of printed.split(LINE_BREAK)) {
    const { groups: { check: passed = "" } = {} } = PASSED.exec(line) ?? {};
    if (passed !== "") {
      results.passed.push(passed);
    }
    const { groups: { check: failed = "", reason = "" } = {} } = FAILED.exec(line) ?? {};
    if (failed !== "") {
      results.failed.push({ check: failed, reason });
    }
  }
  return results;
};

/** What every run of the program reads: where the layers and fixtures are. */
export const programEnvOf = (dir: string): Record<string, string> => ({
  SMOKE_FIXTURES: join(SMOKE_DIR, "fixtures"),
  SMOKE_PREFIX: dir,
});

/**
 * What the program reads when it runs its offscreen checks: the offscreen platform, which reads
 * fonts from one directory, which on Windows must be named. Qt Multimedia decodes in software, with no hardware decoder (an
 * empty list, written `,`), so that the media check runs FFmpeg's own code whatever the runner's
 * graphics.
 */
const runEnvOf = (built: Built): Record<string, string> => {
  const { os } = PLATFORMS[built.variant.platform];
  const runEnv = Object.assign(programEnvOf(built.dir), {
    QT_FFMPEG_DECODING_HW_DEVICE_TYPES: ",",
    QT_QPA_PLATFORM: "offscreen",
  });
  if (os === "windows") {
    runEnv["QT_QPA_FONTDIR"] = "C:/Windows/Fonts";
  }
  return runEnv;
};

/** Runs every check of a program, passes its output on, and returns the results. */
const runAll = async (
  program: string,
  runEnv: Readonly<Record<string, string>>,
): Promise<SmokeResults> => {
  const child = spawn({
    cmd: [program, "all"],
    env: Object.fromEntries([...Object.entries(env), ...Object.entries(runEnv)]),
    stderr: "inherit",
    stdout: "pipe",
  });
  const [printed, code] = await Promise.all([child.stdout.text(), child.exited]);
  process.stdout.write(printed);
  const results = parseSmokeOutput(printed);
  if (code !== NONE && results.failed.length === NONE) {
    results.failed.push({ check: "all", reason: `the program exited with ${String(code)}` });
  }
  return results;
};

/** What `run` is given: the variant, the layers' directory, and the layers to unpack, if any. */
interface RunRequest {
  readonly variant: string;
  readonly dir: string;
  readonly unpack?: Readonly<{ layers: string; artifacts: string }>;
}

const runRequestOf = (args: readonly string[]): RunRequest => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      artifacts: { type: "string" },
      layers: { type: "string" },
      "platform-dir": { type: "string" },
      variant: { type: "string" },
    },
  });
  const { artifacts, layers, variant, "platform-dir": dir } = values;
  if (typeof variant !== "string" || typeof dir !== "string") {
    throw new RefusalError(USAGE);
  }
  if (typeof layers === "string" && typeof artifacts === "string") {
    return { dir, unpack: { artifacts, layers }, variant };
  }
  if (typeof layers === "string" || typeof artifacts === "string") {
    throw new RefusalError(USAGE);
  }
  return { dir, variant };
};

/** Unpacks the variant's layers, which must be exactly its own, in build order. */
const unpackLayers = async (
  unpack: Readonly<{ layers: string; artifacts: string }>,
  variant: string,
  dir: string,
): Promise<void> => {
  checkLayers(await readBelow(unpack.layers), variant);
  process.stdout.write(`${await unpackBelow(unpack.layers, unpack.artifacts, dir)}\n`);
};

/**
 * Unpacks the variant's layers into a directory other than the one they were built in, when
 * they are given; then builds, checks and runs the program.
 */
const runCommand = async (args: readonly string[]): Promise<string> => {
  const { dir, unpack, variant } = runRequestOf(args);
  if (unpack) {
    await unpackLayers(unpack, variant, dir);
  }
  const built = await buildAndCheck(variantById(variant), dir);
  const { failed, passed } = await runAll(built.program, runEnvOf(built));
  if (failed.length > NONE) {
    const named = failed.map(({ check, reason }) => `${check}: ${reason}`).join("; ");
    throw new RefusalError(`the smoke program failed ${named}`);
  }
  return `smoke: ${String(passed.length)} checks passed on ${variant}`;
};

const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  run: runCommand,
};

if (import.meta.main) {
  try {
    const [name = "", ...rest] = process.argv.slice(FIRST_ARGUMENT);
    const { [name]: command } = COMMANDS;
    if (!command) {
      throw new RefusalError(USAGE);
    }
    process.stdout.write(`${await command(rest)}\n`);
  } catch (error) {
    process.stderr.write(`smoke: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
