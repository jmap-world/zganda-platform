// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "../lib";

/**
 * The check of the toolchain itself: that a rustc's LLVM is no newer than the platform's, whose
 * bitcode the two must share for cross-language LTO.
 */

const LINE_BREAK = /\r?\n/u;
const LLVM_LINE = /^LLVM version:\s*(?<version>\S+)\s*$/u;
const VERSION = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$/u;
const SAME = 0;

/** The version on the `LLVM version:` line of `rustc -vV`, such as `23.1.5`. */
export const llvmOfRustc = (rustcVerbose: string): string => {
  for (const line of rustcVerbose.split(LINE_BREAK)) {
    const found = LLVM_LINE.exec(line.trim());
    if (found) {
      const { version = "" } = found.groups ?? {};
      return version;
    }
  }
  throw new RefusalError("`rustc -vV` printed no `LLVM version:` line: pass its whole output");
};

/** A version's three numbers, or a refusal naming it. */
const partsOf = (version: string, whose: string): number[] => {
  const found = VERSION.exec(version);
  if (!found) {
    throw new RefusalError(`${whose} LLVM version \`${version}\` is not <major>.<minor>.<patch>`);
  }
  const { major = "", minor = "", patch = "" } = found.groups ?? {};
  return [major, minor, patch].map(Number);
};

/**
 * Refuses a rustc whose LLVM is newer than the platform's. The platform's linker reads the
 * bitcode of both in a cross-language LTO link, and an older LLVM cannot read a newer one's.
 */
export const checkLlvm = (rustcLlvm: string, platformLlvm: string): void => {
  const rustc = partsOf(rustcLlvm, "rustc's");
  const platform = partsOf(platformLlvm, "the platform's");
  const differs = rustc.findIndex((part, index) => part !== platform[index]);
  if (differs < SAME) {
    return;
  }
  if ((rustc[differs] ?? SAME) > (platform[differs] ?? SAME)) {
    throw new RefusalError(
      `rustc's LLVM ${rustcLlvm} is newer than the platform's LLVM ${platformLlvm}: use a rustc with LLVM ${platformLlvm} or older, or a platform built with a newer LLVM`,
    );
  }
};
