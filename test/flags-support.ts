// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Flags, type Toolchain, flagsFor } from "../src/flags";
import { expect } from "bun:test";
import { variantById } from "../src/platform";

// What the tests of the flags share: a toolchain, a context and checks over lists of flags.

export const TOOLCHAIN: Toolchain = {
  ar: "/opt/toolchain/bin/llvm-ar",
  cc: "/opt/toolchain/bin/clang",
  cxx: "/opt/toolchain/bin/clang++",
  nm: "/opt/toolchain/bin/llvm-nm",
  ranlib: "/opt/toolchain/bin/llvm-ranlib",
  readobj: "/opt/toolchain/bin/llvm-readobj",
  root: "/opt/toolchain",
};
export const BUILD_ROOT = "/work/build";
export const PREFIX = "/zp/prefix";
export const SDK = "/Applications/Xcode.app/MacOSX.sdk";
export const EPOCH = 1_765_324_800;
export const NO_VARIANTS = 0;

/** The flags of the variant with this id. */
export const flagsOf = (id: string): Flags =>
  flagsFor(variantById(id), TOOLCHAIN, {
    buildRoot: BUILD_ROOT,
    epoch: EPOCH,
    prefix: PREFIX,
    sdk: SDK,
  });

export const expectAll = (list: readonly string[], wanted: readonly string[]): void => {
  for (const flag of wanted) {
    expect(list).toContain(flag);
  }
};

export const expectNone = (list: readonly string[], unwanted: readonly string[]): void => {
  for (const flag of unwanted) {
    expect(list).not.toContain(flag);
  }
};

type Lists = Readonly<Record<"cflags" | "cxxflags" | "ldflags" | "rustflags", readonly string[]>>;

/** Every list a compiler or linker reads, for checks that a flag appears nowhere. */
export const everyList = (flags: Lists): string[] => [
  ...flags.cflags,
  ...flags.cxxflags,
  ...flags.ldflags,
  ...flags.rustflags,
];
