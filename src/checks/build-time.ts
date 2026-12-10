// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerName } from "../layer-names";

/**
 * The files of a layer that the binary hardening check passes over: programs and libraries that
 * run only while something is built or tested, and that no application links or ships. They are
 * LLVM's own release build, copied unchanged, so this repository does not choose their flags;
 * their guarantee is the release's OpenPGP signature and Sigstore bundle, which the toolchain
 * build checks before it copies anything. Every other executable and shared library is checked,
 * in every layer, and so is every file of the toolchain layer that no entry here names: the C++
 * runtime and the C start objects the toolchain layer compiles itself, and libLTO.
 */

/**
 * One build-time-only file of a layer, named by its exact path relative to the prefix, or a narrow
 * family of them, named by a pattern the whole path must match; and why it may go unchecked.
 */
export interface BuildTimeOnly {
  readonly layer: LayerName;
  readonly path: string;
  readonly pattern: boolean;
  readonly reason: string;
}

const TOOL_REASON =
  "a program of LLVM's verified release build that compiles, links or inspects code while a layer or program is built; it never ships in an application";

/** The programs the toolchain layer copies out of the release's `bin/`, on every system. */
const TOOLS = [
  "clang",
  "ld.lld",
  "lld",
  "llvm-ar",
  "llvm-nm",
  "llvm-nm.exe",
  "llvm-objcopy",
  "llvm-readobj",
  "llvm-readobj.exe",
  "llvm-symbolizer",
];

export const BUILD_TIME_ONLY: readonly BuildTimeOnly[] = [
  ...TOOLS.map((name) => ({
    layer: "toolchain" as const,
    path: `toolchain/bin/${name}`,
    pattern: false,
    reason: TOOL_REASON,
  })),
  {
    layer: "toolchain",
    path: String.raw`^toolchain/lib/clang/\d+/lib/(?:x86_64|aarch64)-unknown-linux-gnu/libclang_rt\.[a-z0-9_]+\.so$`,
    pattern: true,
    reason:
      "a shared sanitizer runtime of LLVM's verified release build on Linux, loaded only by test builds compiled with a sanitizer; an application never ships one",
  },
  {
    layer: "toolchain",
    path: String.raw`^toolchain/lib/clang/\d+/lib/darwin/libclang_rt\.[a-z0-9_]+_osx_dynamic\.dylib$`,
    pattern: true,
    reason:
      "a sanitizer runtime of LLVM's verified release build on macOS, loaded only by test builds compiled with a sanitizer; an application never ships one",
  },
];

/** Whether an entry names a file, by its path relative to the prefix. */
const names = (entry: BuildTimeOnly, path: string): boolean => {
  if (entry.pattern) {
    return new RegExp(entry.path, "u").test(path);
  }
  return entry.path === path;
};

/** Whether the binary hardening check passes over a file of a layer. */
export const isBuildTimeOnly = (layer: LayerName, path: string): boolean =>
  BUILD_TIME_ONLY.some((entry) => entry.layer === layer && names(entry, path));
