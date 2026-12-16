// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Built, SMOKE_DIR, UNIT_SEPARATOR, buildAndCheck, buildProgram } from "./build";
import { PLATFORMS, type Variant, variantById } from "../platform";
import { RefusalError, messageOf, run } from "../lib";
import { checkLayers, smokeMatrix } from "./matrix";
import { env, spawn } from "bun";
import { readBelow, unpackBelow } from "../below";
import { join } from "node:path/posix";
import { parseArgs } from "node:util";
import process from "node:process";
import { readFile } from "node:fs/promises";
import { toolchainOf } from "../toolchain";

/**
 * The smoke test: the program in `smoke/`, built against a variant's layers the way zganda is
 * built, checked as a binary and run. `matrix` lists its jobs from the build plan; `run` unpacks
 * one variant's layers, builds the program, checks it and runs every check it has.
 */

const USAGE = [
  "usage: bun src/smoke/smoke.ts matrix <plan.json>",
  "       bun src/smoke/smoke.ts run --variant <id> --platform-dir <dir> [--layers <layers.json> --artifacts <dir>]",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const LINE_BREAK = /\r?\n/u;
const PASSED = /^ok (?<check>\S+)$/u;
const FAILED = /^FAIL (?<check>[^:\s]+): (?<reason>.*)$/u;
/**
 * The symbols of Xlib, its Xkb extension and xcb. expat's `XML_*` and libxkbcommon's `xkb_*`,
 * which every Linux variant links, do not match: an Xlib function is `X`, then a capital, then a
 * lower-case letter.
 */
const X11_SYMBOL = /^(?:xcb_|X[A-Z][a-z]|Xkb[A-Z])/u;
const LAST_FIELD = /(?<name>\S+)\s*$/u;

/**
 * The coverage instrumentation `cargo fuzz build --sanitizer none` gives Rust code on Linux
 * (rust-fuzz/cargo-fuzz, `src/project.rs`). Rust's own AddressSanitizer is unstable, so on stable
 * Rust the Rust code takes the coverage counters alone; the layers' C and C++ carry both.
 */
const CARGO_FUZZ_FLAGS: readonly string[] = [
  "-Cpasses=sancov-module",
  "-Cllvm-args=-sanitizer-coverage-level=4",
  "-Cllvm-args=-sanitizer-coverage-inline-8bit-counters",
  "-Cllvm-args=-sanitizer-coverage-pc-table",
  "-Cllvm-args=-sanitizer-coverage-trace-compares",
  "--cfg",
  "fuzzing",
  "-Cllvm-args=-simplifycfg-branch-fold-threshold=0",
  "-Cllvm-args=-sanitizer-coverage-stack-depth",
];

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

/** The symbols among `names` that belong to X11 or xcb, which no variant may link. */
export const x11Symbols = (names: readonly string[]): string[] =>
  names.filter((name) => X11_SYMBOL.test(name));

/** The symbol names in `llvm-nm`'s output, defined or not: the last field of each line. */
export const symbolsOf = (printed: string): string[] =>
  printed
    .split(LINE_BREAK)
    .map((line) => {
      const { groups: { name = "" } = {} } = LAST_FIELD.exec(line) ?? {};
      return name;
    })
    .filter((name) => name !== "" && !name.endsWith(":"));

/** Refuses a program that names a symbol of X11 or xcb. */
const checkNoX11 = async (built: Built): Promise<void> => {
  const { nm } = toolchainOf(built.dir, built.variant.platform);
  const found = x11Symbols(symbolsOf(await run([nm, built.program])));
  if (found.length > NONE) {
    throw new RefusalError(`the smoke program links X11 or xcb: ${found.join(", ")}`);
  }
};

/**
 * What every run of the program reads: where the layers and fixtures are, and the sanitizers'
 * options. In an ASan variant, AddressSanitizer's memory errors still end the program, but leaks
 * are not checked, and UndefinedBehaviorSanitizer reports and goes on, as the variant builds it:
 * finding leaks and undefined behaviour in the libraries is the fuzzers' work, and the reports
 * stay in the log (docs/REGISTER.md).
 */
export const programEnvOf = (variant: Variant, dir: string): Record<string, string> => {
  const programEnv: Record<string, string> = {
    SMOKE_FIXTURES: join(SMOKE_DIR, "fixtures"),
    SMOKE_PREFIX: dir,
  };
  if (variant.kind === "asan") {
    programEnv["ASAN_OPTIONS"] = "detect_leaks=0";
    programEnv["UBSAN_OPTIONS"] = "print_stacktrace=1";
  }
  return programEnv;
};

/**
 * What the program reads when it runs its offscreen checks: the offscreen platform, and
 * plasma-integration's theme on Linux. The offscreen platform reads fonts from one directory,
 * which on Windows must be named. Qt Multimedia decodes in software, with no hardware decoder (an
 * empty list, written `,`), so that the media check runs FFmpeg's own code whatever the runner's
 * graphics.
 */
const runEnvOf = (built: Built): Record<string, string> => {
  const { os } = PLATFORMS[built.variant.platform];
  const runEnv = Object.assign(programEnvOf(built.variant, built.dir), {
    QT_FFMPEG_DECODING_HW_DEVICE_TYPES: ",",
    QT_QPA_PLATFORM: "offscreen",
  });
  if (os === "linux") {
    runEnv["QT_QPA_PLATFORMTHEME"] = "kde";
  }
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

/** A check of the program linked with cargo-fuzz's flags, named apart from the first run's. */
const fuzzed = (check: string): string => `${check} (cargo-fuzz flags)`;

/**
 * Runs the program. An ASan variant links it a second time, with cargo-fuzz's coverage flags
 * added to its Rust, and runs that too: neither links libFuzzer, so the coverage callbacks of the
 * layers' `-fsanitize=fuzzer-no-link` objects are the sanitizer runtime's.
 */
const runChecks = async (built: Built): Promise<SmokeResults> => {
  const runEnv = runEnvOf(built);
  const results = await runAll(built.program, runEnv);
  if (built.variant.kind !== "asan") {
    return results;
  }
  const rustflags = built.buildEnv["CARGO_ENCODED_RUSTFLAGS"] ?? "";
  const fuzzEnv = Object.fromEntries([
    ...Object.entries(built.buildEnv),
    ["CARGO_ENCODED_RUSTFLAGS", [rustflags, ...CARGO_FUZZ_FLAGS].join(UNIT_SEPARATOR)],
  ]);
  const target = join(SMOKE_DIR, "target", `${built.variant.id}-fuzz`);
  const program = await buildProgram(built.variant, fuzzEnv, target);
  const second = await runAll(program, runEnv);
  return {
    failed: [
      ...results.failed,
      ...second.failed.map(({ check, reason }) => ({ check: fuzzed(check), reason })),
    ],
    passed: [...results.passed, ...second.passed.map((check) => fuzzed(check))],
  };
};

const matrix = async (args: readonly string[]): Promise<string> => {
  const [path = "", ...rest] = args;
  if (path === "" || rest.length > NONE) {
    throw new RefusalError(USAGE);
  }
  const plan: unknown = JSON.parse(await readFile(path, "utf8"));
  return JSON.stringify(smokeMatrix(plan));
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
  await checkNoX11(built);
  const { failed, passed } = await runChecks(built);
  if (failed.length > NONE) {
    const named = failed.map(({ check, reason }) => `${check}: ${reason}`).join("; ");
    throw new RefusalError(`the smoke program failed ${named}`);
  }
  return `smoke: ${String(passed.length)} checks passed on ${variant}`;
};

const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  matrix,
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
