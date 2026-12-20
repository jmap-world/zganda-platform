// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Flags, Toolchain } from "../flags";
import { PLATFORMS, type PlatformId, type Variant } from "../platform";
import { RefusalError, run } from "../lib";
import { TOOLCHAIN_DIR, toolchainOf } from "../toolchain";
import { checkLlvm, llvmOfRustc } from "../checks/llvm";
import { dirname, join } from "node:path/posix";
import { probeOptions, qmakeOf } from "./probe";
import { FLAGS_FILE } from "../layers/base-flags";
import { MSVC_KEYS } from "../probe";
import { PLACEHOLDERS } from "../layers/toolchain";
import { bannerOf } from "../build-inputs";
import { checkHardening } from "../checks/hardening";
import { checkMsvc } from "../checks/msvc";
import { checkNeeds } from "./needs";
import { hostStepEnv } from "../host-fence";
import { isTable } from "../toml-table";
import nodePath from "node:path";
import { pythonOf } from "../host-checks";
import { readFile } from "node:fs/promises";
import { runRetrying } from "../retry";
import { which } from "bun";

/**
 * Builds the smoke program against a variant's layers with the variant's own flags, and checks
 * the binary. The program is built with cargo the way zganda is: rustc links it, with the flags
 * `share/zganda-platform/flags.json` gives consumers.
 */

/**
 * The smoke program's crate, also the directory `{build}` of the flags stands for. The host's own
 * path module resolves it, since a POSIX resolve does not see a Windows drive as a root and gives
 * a path without its drive letter, which native tools cannot open.
 */
export const SMOKE_DIR = nodePath
  .resolve(import.meta.dir, "..", "..", "smoke")
  .replaceAll("\\", "/");
const NONE = 0;
/** The separator of the arguments in `CARGO_ENCODED_RUSTFLAGS`, which may hold spaces. */
export const UNIT_SEPARATOR = "\u001F";

/** Rust's name for each platform's target, which cargo's linker variable is named after. */
const TARGETS: Readonly<Record<PlatformId, string>> = {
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
 * The linker cargo gives rustc: on Windows MSVC's `link.exe` by its full path, since Git's shell
 * puts its own `link` first on PATH. On macOS the system's `cc` runs ld64, which the flags point
 * at the toolchain's libLTO.
 */
const linkerEnv = (variant: Variant): Record<string, string> => {
  const target = TARGETS[variant.platform].toUpperCase().replaceAll("-", "_");
  if (PLATFORMS[variant.platform].os === "windows") {
    return { [`CARGO_TARGET_${target}_LINKER`]: msvcLinker() };
  }
  return {};
};

/**
 * Everything the build reads from its environment: the variant's tools and flags, which cargo,
 * the cc crate and the CMake probe all read, the linker, the variant's qmake, which CXX-Qt
 * asks, the layers' directory, which the probe searches, and the probe's options, the
 * toolchain's archiver and mise's Python among them.
 */
const buildEnvOf = async (
  variant: Variant,
  dir: string,
  tc: Toolchain,
): Promise<Record<string, string>> => {
  const flags = await readFlags(variant, dir);
  const tools = Object.assign(pythonOf(variant.platform), { toolchain: tc });
  return Object.assign(flags.env, linkerEnv(variant), {
    CARGO_ENCODED_RUSTFLAGS: flags.rustflags.join(UNIT_SEPARATOR),
    CFLAGS: flags.cflags.join(" "),
    CXXFLAGS: flags.cxxflags.join(" "),
    LDFLAGS: flags.ldflags.join(" "),
    QMAKE: qmakeOf(variant, dir),
    SMOKE_CMAKE_ARGS: probeOptions(variant, dir, tools).join(UNIT_SEPARATOR),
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

/** The target directory of a variant's program, which `buildAndCheck` builds. */
export const targetDirOf = (variant: Variant): string => join(SMOKE_DIR, "target", variant.id);

/** Where cargo puts the program of a variant built into `targetDir`. */
export const programPath = (variant: Variant, targetDir: string): string => {
  let suffix = "";
  if (isWindows(variant.platform)) {
    suffix = ".exe";
  }
  return join(targetDir, profileOf(variant).outDir, `smoke${suffix}`);
};

/**
 * The cargo command that runs the smoke workspace's qmake check, with the program's profile and
 * target directory. The check asks QMAKE for Qt's version the way CXX-Qt's build scripts do, and
 * prints what qmake answered, which those scripts do not.
 */
export const qmakeCheckCommand = (
  variant: Variant,
  manifest: string,
  targetDir: string,
): string[] => [
  "cargo",
  "run",
  "--locked",
  ...profileOf(variant).args,
  "--manifest-path",
  manifest,
  "--target-dir",
  targetDir,
  "--package",
  "smoke-qmake-check",
];

/**
 * Builds the program into a target directory of its own, and returns its path. Rust is
 * optimised in every variant but debug, as cargo-fuzz also builds it. Cargo runs with the PATH of
 * a build step and its own directory, which the probe's CMake inherits. The crates are fetched
 * first, in a step of their own that is tried again when the registry fails, so that the build,
 * which is never tried again, finds them all in cargo's cache. Before the build, the qmake check
 * runs with the build's environment, so that a qmake CXX-Qt cannot use is refused with what it
 * answered.
 */
export const buildProgram = async (
  variant: Variant,
  buildEnv: Readonly<Record<string, string>>,
  targetDir: string,
): Promise<string> => {
  const { args } = profileOf(variant);
  const manifest = join(SMOKE_DIR, "Cargo.toml");
  const env = hostStepEnv(buildEnv, ["cargo"]);
  await runRetrying("cargo fetch", ["cargo", "fetch", "--locked", "--manifest-path", manifest], {
    run: { env, showOutput: true },
  });
  await run(qmakeCheckCommand(variant, manifest, targetDir), { env, showOutput: true });
  await run(
    ["cargo", "build", "--locked", ...args, "--manifest-path", manifest, "--target-dir", targetDir],
    { env, showOutput: true },
  );
  return programPath(variant, targetDir);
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

/** A version the toolchain layer's `toolchain.json` in `dir` records under `key`. */
const recorded = async (dir: string, key: string): Promise<string> => {
  const path = join(dir, TOOLCHAIN_DIR, "toolchain.json");
  const record: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isTable(record) || typeof record[key] !== "string") {
    throw new RefusalError(`${path} must record \`${key}\``);
  }
  return record[key];
};

/**
 * Refuses a compiler that cannot link the layers, by the rule a consumer follows: on Windows a
 * `cl` whose `_MSC_FULL_VER` is not the toolchain layer's, elsewhere a rustc whose LLVM is newer
 * than the toolchain layer's.
 */
const checkCompilers = async (variant: Variant, dir: string): Promise<void> => {
  if (isWindows(variant.platform)) {
    checkMsvc(await bannerOf("cl"), await recorded(dir, MSVC_KEYS.fullVersion));
    return;
  }
  checkLlvm(llvmOfRustc(await run(["rustc", "-vV"])), await recorded(dir, "llvm"));
};

/**
 * Builds the program against the layers in `dir`, and refuses it unless its needed libraries
 * are its platform's list and it has its variant's hardening. A compiler that cannot link the
 * layers is refused before the build.
 */
export const buildAndCheck = async (variant: Variant, dir: string): Promise<Built> => {
  const tc = toolchainOf(dir, variant.platform);
  const buildEnv = await buildEnvOf(variant, dir, tc);
  await checkCompilers(variant, dir);
  const program = await buildProgram(variant, buildEnv, targetDirOf(variant));
  await checkNeeds({ program, readobj: tc.readobj, variant }, dir);
  await checkHardened(program, variant, tc);
  return { buildEnv, dir, program, variant };
};
