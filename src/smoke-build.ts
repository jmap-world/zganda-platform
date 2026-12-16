// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Flags, Toolchain } from "./flags";
import { PLATFORMS, type PlatformId, type Variant } from "./platform";
import { RefusalError, run } from "./lib";
import { TOOLCHAIN_DIR, toolchainOf } from "./toolchain";
import { checkLlvm, llvmOfRustc } from "./checks/llvm";
import { compareNeeds, neededLibraries } from "./checks/needs";
import { dirname, join, resolve } from "node:path/posix";
import { probeOptions, qmakeOf } from "./smoke-probe";
import { FLAGS_FILE } from "./layers/base-flags";
import { PLACEHOLDERS } from "./layers/toolchain";
import { checkHardening } from "./checks/hardening";
import { isTable } from "./toml-table";
import { readFile } from "node:fs/promises";
import { which } from "bun";

/**
 * Builds the smoke program against a variant's layers with the variant's own flags, and checks
 * the binary. The program is built with cargo the way zganda is: rustc links it, with the flags
 * `share/zganda-platform/flags.json` gives consumers.
 */

/** The smoke program's crate, also the directory `{build}` of the flags stands for. */
export const SMOKE_DIR = resolve(import.meta.dir, "..", "smoke").replaceAll("\\", "/");
const NONE = 0;
/** The separator of the arguments in `CARGO_ENCODED_RUSTFLAGS`, which may hold spaces. */
export const UNIT_SEPARATOR = "\u001F";
const LINE_BREAK = /\r?\n/u;

/** Rust's name for each platform's target, which cargo's linker variable is named after. */
const TARGETS: Readonly<Record<PlatformId, string>> = {
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "macos-arm64": "aarch64-apple-darwin",
  "windows-arm64": "aarch64-pc-windows-msvc",
  "windows-x64": "x86_64-pc-windows-msvc",
};

/** A built smoke program, and the environment it was built with. */
export interface Built {
  readonly variant: Variant;
  readonly dir: string;
  readonly program: string;
  readonly buildEnv: Readonly<Record<string, string>>;
}

const isWindows = (platform: PlatformId): boolean => PLATFORMS[platform].os === "windows";

/** A text with each placeholder replaced by its value. */
export const fillPlaceholders = (
  text: string,
  values: Readonly<Record<string, string>>,
): string => {
  let filled = text;
  for (const [name, value] of Object.entries(values)) {
    filled = filled.replaceAll(name, value);
  }
  return filled;
};

/** The libraries a needs file lists, one on each line. */
export const needsOf = (text: string): string[] =>
  text
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The value each placeholder of the flags file stands for here. */
const placeholderValues = async (
  variant: Variant,
  dir: string,
): Promise<Readonly<Record<string, string>>> => {
  const values: Record<string, string> = {
    [PLACEHOLDERS.build]: SMOKE_DIR,
    [PLACEHOLDERS.prefix]: dir,
  };
  if (PLATFORMS[variant.platform].os === "macos") {
    const sdk = await run(["xcrun", "--sdk", "macosx", "--show-sdk-path"]);
    values[PLACEHOLDERS.sdk] = sdk.trim();
  }
  return values;
};

const texts = (value: unknown, key: string): string[] => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new RefusalError(`${FLAGS_FILE}: \`${key}\` must be a list of strings`);
  }
  return value;
};

/** The variant's flags for consumers, from the base layer's flags file, placeholders filled. */
const readFlags = async (variant: Variant, dir: string): Promise<Flags> => {
  const values = await placeholderValues(variant, dir);
  const written = await readFile(join(dir, FLAGS_FILE), "utf8");
  const parsed: unknown = JSON.parse(fillPlaceholders(written, values));
  if (!isTable(parsed) || !isTable(parsed["env"])) {
    throw new RefusalError(`${FLAGS_FILE} must hold the variant's flags, as the base layer writes`);
  }
  return {
    cflags: texts(parsed["cflags"], "cflags"),
    cxxflags: texts(parsed["cxxflags"], "cxxflags"),
    env: Object.fromEntries(
      Object.entries(parsed["env"]).map((entry: readonly [string, unknown]) => {
        const [key, value] = entry;
        return [key, String(value)];
      }),
    ),
    ldflags: texts(parsed["ldflags"], "ldflags"),
    rustflags: texts(parsed["rustflags"], "rustflags"),
  };
};

/** MSVC's `link.exe`, beside the `cl` that vcvarsall put on PATH. */
const msvcLinker = (): string => {
  const cl = which("cl");
  if (typeof cl !== "string") {
    throw new RefusalError("`cl` is not on PATH: run vcvarsall.bat <x64|arm64> first");
  }
  return join(dirname(cl.replaceAll("\\", "/")), "link.exe");
};

/**
 * The linker cargo gives rustc: on Linux the toolchain's clang, which runs lld and reads the
 * bitcode of a ThinLTO link; on Windows MSVC's `link.exe` by its full path, since Git's shell puts
 * its own `link` first on PATH. On macOS the system's `cc` runs ld64, which the flags point at the
 * toolchain's libLTO.
 */
const linkerEnv = (variant: Variant, tc: Toolchain): Record<string, string> => {
  const target = TARGETS[variant.platform].toUpperCase().replaceAll("-", "_");
  const name = `CARGO_TARGET_${target}_LINKER`;
  const { os } = PLATFORMS[variant.platform];
  if (os === "linux") {
    return { [name]: tc.cc };
  }
  if (os === "windows") {
    return { [name]: msvcLinker() };
  }
  return {};
};

/**
 * Everything the build reads from its environment: the variant's tools and flags, which cargo,
 * the cc crate and the CMake probe all read, the linker, the variant's qmake, which CXX-Qt
 * asks, the layers' directory, which the probe searches, and the probe's options.
 */
const buildEnvOf = async (variant: Variant, dir: string): Promise<Record<string, string>> => {
  const flags = await readFlags(variant, dir);
  return Object.assign(flags.env, linkerEnv(variant, toolchainOf(dir, variant.platform)), {
    CARGO_ENCODED_RUSTFLAGS: flags.rustflags.join(UNIT_SEPARATOR),
    CFLAGS: flags.cflags.join(" "),
    CXXFLAGS: flags.cxxflags.join(" "),
    LDFLAGS: flags.ldflags.join(" "),
    QMAKE: await qmakeOf(variant, dir),
    SMOKE_CMAKE_ARGS: probeOptions(variant, dir).join(UNIT_SEPARATOR),
    SMOKE_PREFIX: dir,
  });
};

/** Cargo's profile for a variant, and the directory it builds into. */
const profileOf = (variant: Variant): { args: string[]; outDir: string } => {
  if (variant.kind === "debug") {
    return { args: [], outDir: "debug" };
  }
  return { args: ["--release"], outDir: "release" };
};

/**
 * Builds the program into a target directory of its own, and returns its path. Rust is
 * optimised in every variant but debug, as cargo-fuzz also builds it.
 */
export const buildProgram = async (
  variant: Variant,
  buildEnv: Readonly<Record<string, string>>,
  targetDir: string,
): Promise<string> => {
  const { args, outDir } = profileOf(variant);
  const manifest = join(SMOKE_DIR, "Cargo.toml");
  await run(
    ["cargo", "build", "--locked", ...args, "--manifest-path", manifest, "--target-dir", targetDir],
    { env: buildEnv, showOutput: true },
  );
  let suffix = "";
  if (isWindows(variant.platform)) {
    suffix = ".exe";
  }
  return join(targetDir, outDir, `smoke${suffix}`);
};

/** Refuses a program whose needed libraries differ from its platform's list. */
const checkNeeds = async (program: string, variant: Variant, tc: Toolchain): Promise<void> => {
  const name = `smoke/expect/needs-${variant.platform}.txt`;
  const listed = needsOf(await readFile(join(SMOKE_DIR, "..", name), "utf8"));
  const { extra, missing } = compareNeeds(await neededLibraries(program, tc.readobj), listed);
  if (extra.length > NONE || missing.length > NONE) {
    throw new RefusalError(
      `the smoke program's needed libraries differ from ${name}: not listed: ${extra.join(", ") || "none"}; listed but not needed: ${missing.join(", ") || "none"}`,
    );
  }
};

/** Refuses a program that lacks a hardening property of its variant. */
const checkHardened = async (program: string, variant: Variant, tc: Toolchain): Promise<void> => {
  const findings = await checkHardening(program, variant, tc.readobj);
  if (findings.length > NONE) {
    throw new RefusalError(
      `the smoke program lacks ${findings.map((finding) => finding.missing).join(", ")}`,
    );
  }
};

/** Refuses a rustc whose LLVM is newer than the toolchain layer's, on macOS and Linux. */
const checkRustc = async (variant: Variant, dir: string): Promise<void> => {
  if (isWindows(variant.platform)) {
    return;
  }
  const path = join(dir, TOOLCHAIN_DIR, "toolchain.json");
  const record: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isTable(record) || typeof record["llvm"] !== "string") {
    throw new RefusalError(`${path} must record the toolchain's LLVM`);
  }
  checkLlvm(llvmOfRustc(await run(["rustc", "-vV"])), record["llvm"]);
};

/**
 * Builds the program against the layers in `dir`, and refuses it unless its needed libraries
 * are its platform's list and it has its variant's hardening; on macOS and Linux, a rustc whose
 * LLVM cannot read the layers' bitcode is refused before the build.
 */
export const buildAndCheck = async (variant: Variant, dir: string): Promise<Built> => {
  const buildEnv = await buildEnvOf(variant, dir);
  await checkRustc(variant, dir);
  const program = await buildProgram(variant, buildEnv, join(SMOKE_DIR, "target", variant.id));
  const tc = toolchainOf(dir, variant.platform);
  await checkNeeds(program, variant, tc);
  await checkHardened(program, variant, tc);
  return { buildEnv, dir, program, variant };
};
