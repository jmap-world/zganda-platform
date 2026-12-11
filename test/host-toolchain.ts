// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { dirname, join } from "node:path/posix";
import { realpath, stat } from "node:fs/promises";
import { READOBJ } from "./readobj-support";
import type { Toolchain } from "../src/flags";
import { hostPlatform } from "../src/platform";
import process from "node:process";
import { run } from "../src/lib";
import { sdkOf } from "../src/host-checks";
import { which } from "bun";

/**
 * The time a test that runs the host's compiler is given, in milliseconds. On a fresh CI runner
 * the first run of the compiler in a job reads it from a cold disk: one small file then took
 * from one to more than five seconds to compile, past Bun's default of five, while the next took
 * 30 ms. Whichever test runs the compiler first pays for it.
 */
export const COMPILE_TIMEOUT = 60_000;

/** The absolute path of a program on PATH, or a refusal that names it. */
const onPath = (name: string): string => {
  const found = which(name);
  if (found === null) {
    throw new Error(`\`${name}\` is not on PATH: the build test needs the host's compiler`);
  }
  return found.replaceAll("\\", "/");
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/** The path of one of Xcode's programs. */
const xcrunFind = async (name: string): Promise<string> => {
  const found = await run(["xcrun", "-f", name]);
  return found.trim();
};

/** Xcode's programs, by the names `xcrun` finds them under. */
const macosToolchain = async (): Promise<Toolchain> => {
  const [cc, cxx, ar, ranlib, nm] = await Promise.all(
    ["clang", "clang++", "ar", "ranlib", "nm"].map(async (name) => {
      const found = await xcrunFind(name);
      return found;
    }),
  );
  return {
    ar: ar ?? "",
    cc: cc ?? "",
    cxx: cxx ?? "",
    nm: nm ?? "",
    ranlib: ranlib ?? "",
    readobj: READOBJ,
    root: dirname(dirname(cc ?? "")),
  };
};

/**
 * The host's clang and the LLVM programs beside it. A release variant's objects are ThinLTO
 * bitcode, which only LLVM's archiver indexes; GNU's is used where LLVM's is not installed.
 */
const linuxToolchain = async (): Promise<Toolchain> => {
  const cc = await realpath(onPath("clang"));
  const bin = dirname(cc);
  const llvm = async (name: string, fallback: string): Promise<string> => {
    const beside = join(bin, `llvm-${name}`);
    if (await exists(beside)) {
      return beside;
    }
    return onPath(fallback);
  };
  const [ar, ranlib, nm] = await Promise.all([
    llvm("ar", "ar"),
    llvm("ranlib", "ranlib"),
    llvm("nm", "nm"),
  ]);
  return { ar, cc, cxx: join(bin, "clang++"), nm, ranlib, readobj: READOBJ, root: dirname(bin) };
};

/** MSVC's compiler and librarian, from the environment vcvarsall set up. */
const windowsToolchain = (): Toolchain => {
  const cl = onPath("cl");
  const lib = onPath("lib");
  const dumpbin = onPath("dumpbin");
  return {
    ar: lib,
    cc: cl,
    cxx: cl,
    nm: dumpbin,
    ranlib: lib,
    readobj: READOBJ,
    root: dirname(cl),
  };
};

/**
 * The host's own compilers, standing in for the toolchain layer, which the build test does not
 * build, with the pinned release's `llvm-readobj`, which the checks of the binaries a layer adds
 * read every format with.
 */
export const hostToolchain = async (): Promise<Toolchain> => {
  if (process.platform === "darwin") {
    const found = await macosToolchain();
    return found;
  }
  if (process.platform === "win32") {
    return windowsToolchain();
  }
  const found = await linuxToolchain();
  return found;
};

/**
 * The options that let the host's clang find the SDK: on macOS, Xcode's clang finds it without
 * help only when run through `xcrun`. None elsewhere.
 */
export const sysroot = async (): Promise<string[]> => {
  const { sdk } = await sdkOf(hostPlatform());
  if (typeof sdk === "string") {
    return ["-isysroot", sdk];
  }
  return [];
};
