// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LINUX_TRIPLES, TOOLS } from "../recipes/llvm-release";
import { PLATFORMS, type PlatformId } from "../platform";
import type { Component } from "../pins";
import type { LayerName } from "../layer-names";
import { TOOLCHAIN_DIR } from "../toolchain";

/**
 * The files of a layer that the binary hardening check passes over: programs and libraries that
 * run only while something is built or tested, and that no application links or ships. They are
 * LLVM's own release build, copied unchanged, so this repository does not choose their flags;
 * their guarantee is the release's OpenPGP signature and Sigstore bundle, which are checked
 * before anything reads the release. Each file is named exactly, for each platform that ships it.
 * Every other executable and shared library is checked, in every layer, and so is every file of
 * the toolchain layer that no entry here names: the C++ runtime and the C start objects the
 * toolchain layer compiles itself, and libLTO.
 */

/** One build-time-only file of a layer, by its path relative to the prefix, and why. */
export interface BuildTimeOnly {
  readonly layer: LayerName;
  readonly path: string;
  readonly reason: string;
}

const TOOL_REASON =
  "a program of LLVM's verified release build that compiles, links or inspects code while a layer or program is built; it never ships in an application";

const SANITIZER_REASON =
  "a shared sanitizer runtime of LLVM's verified release build, loaded only by test builds compiled with that sanitizer; an application never ships one";

/** The shared sanitizer runtimes of LLVM's release that the toolchain layer ships, by platform. */
const SANITIZERS: Readonly<Partial<Record<PlatformId, readonly string[]>>> = {
  "linux-arm64": [
    "libclang_rt.asan.so",
    "libclang_rt.hwasan.so",
    "libclang_rt.tsan.so",
    "libclang_rt.ubsan_minimal.so",
    "libclang_rt.ubsan_standalone.so",
  ],
  "linux-x64": [
    "libclang_rt.asan.so",
    "libclang_rt.dyndd.so",
    "libclang_rt.hwasan.so",
    "libclang_rt.hwasan_aliases.so",
    "libclang_rt.memprof.so",
    "libclang_rt.nsan.so",
    "libclang_rt.tsan.so",
    "libclang_rt.ubsan_minimal.so",
    "libclang_rt.ubsan_standalone.so",
  ],
  "macos-arm64": [
    "libclang_rt.asan_osx_dynamic.dylib",
    "libclang_rt.lsan_osx_dynamic.dylib",
    "libclang_rt.rtsan_osx_dynamic.dylib",
    "libclang_rt.stats_osx_dynamic.dylib",
    "libclang_rt.tsan_osx_dynamic.dylib",
    "libclang_rt.tysan_osx_dynamic.dylib",
    "libclang_rt.ubsan_minimal_osx_dynamic.dylib",
    "libclang_rt.ubsan_osx_dynamic.dylib",
  ],
};

const MAJOR = /^\d+/u;

/** The directory of clang's runtimes for a platform, relative to the toolchain directory. */
const runtimeDirOf = (platform: PlatformId, version: string): string => {
  const [major = ""] = MAJOR.exec(version) ?? [];
  const { [platform]: triple = "darwin" } = LINUX_TRIPLES;
  return `lib/clang/${major}/lib/${triple}`;
};

/**
 * The build-time-only files of the toolchain layer built with `llvm` for a platform: the
 * programs the layer copies out of the release's `bin/` there, and the platform's shared
 * sanitizer runtimes.
 */
export const buildTimeOnly = (llvm: Component, platform: PlatformId): BuildTimeOnly[] => {
  const tools = TOOLS[PLATFORMS[platform].os].map((name) => ({
    layer: "toolchain" as const,
    path: `${TOOLCHAIN_DIR}/bin/${name}`,
    reason: TOOL_REASON,
  }));
  const runtimes = (SANITIZERS[platform] ?? []).map((name) => ({
    layer: "toolchain" as const,
    path: `${TOOLCHAIN_DIR}/${runtimeDirOf(platform, llvm.version)}/${name}`,
    reason: SANITIZER_REASON,
  }));
  return [...tools, ...runtimes];
};

/**
 * The paths, relative to the prefix, that the binary check passes over in a layer built for a
 * platform from `components`: none, unless the layer is the toolchain and holds LLVM's release.
 */
export const uncheckedPaths = (
  layer: LayerName,
  platform: PlatformId,
  components: readonly Component[],
): string[] => {
  const llvm = components.find((component) => component.build === "llvm-release");
  if (!llvm) {
    return [];
  }
  return buildTimeOnly(llvm, platform)
    .filter((entry) => entry.layer === layer)
    .map((entry) => entry.path);
};
