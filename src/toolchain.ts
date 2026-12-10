// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type PlatformId } from "./platform";
import { dirname, join } from "node:path/posix";
import { RefusalError } from "./lib";
import type { Toolchain } from "./flags";
import { which } from "bun";

/** The absolute path of a program on PATH, with forward slashes, or a refusal naming it. */
const onPath = (name: string): string => {
  const found = which(name);
  if (typeof found !== "string") {
    throw new RefusalError(`\`${name}\` is not on PATH: run vcvarsall.bat <x64|arm64> first`);
  }
  return found.replaceAll("\\", "/");
};

/** The directory of the prefix that the toolchain layer installs into. */
export const TOOLCHAIN_DIR = "toolchain";

/**
 * The programs of an LLVM installation in `root`, which holds `bin/`, by absolute path. On
 * Windows the compilers are MSVC's, the runner's, which vcvarsall put on PATH, and `root` holds
 * only `llvm-readobj` and `llvm-nm`, which read every format, for the checks.
 */
export const toolchainIn = (root: string, platform: PlatformId): Toolchain => {
  const bin = join(root, "bin");
  if (PLATFORMS[platform].os === "windows") {
    const cl = onPath("cl");
    const lib = onPath("lib");
    return {
      ar: lib,
      cc: cl,
      cxx: cl,
      nm: join(bin, "llvm-nm.exe"),
      ranlib: lib,
      readobj: join(bin, "llvm-readobj.exe"),
      root: dirname(cl),
    };
  }
  return {
    ar: join(bin, "llvm-ar"),
    cc: join(bin, "clang"),
    cxx: join(bin, "clang++"),
    nm: join(bin, "llvm-nm"),
    ranlib: join(bin, "llvm-ranlib"),
    readobj: join(bin, "llvm-readobj"),
    root,
  };
};

/** The programs of the toolchain layer unpacked into a prefix, by absolute path. */
export const toolchainOf = (prefix: string, platform: PlatformId): Toolchain =>
  toolchainIn(join(prefix, TOOLCHAIN_DIR), platform);
