// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Kind, Level, Platform } from "./platform";

/*
 * The flags of clang and rustc that `flagsFor` builds a macOS or Linux variant's flags from, and
 * the CPU levels of rustc, which Windows shares.
 */

/**
 * The oldest CPU a level runs on, and the CPU its code is scheduled for. The Armv8.2-A level adds
 * RCpc, whose load-acquire instruction the acquire loads of C++ and Rust atomics compile to:
 * every Armv8.2-A core of a Linux or Windows machine has it but a few, which `docs/CONSUMING.md`
 * names. It is tuned for the Neoverse N1, the core of the Arm servers and boards it mostly runs
 * on. macOS runs on the M1 and later and is tuned for the newest Apple core LLVM knows. Tuning
 * changes no instruction a CPU must support.
 */
export const C_LEVEL: Readonly<Record<Level, readonly string[]>> = {
  "apple-m1": ["-mcpu=apple-m1", "-mtune=apple-m5"],
  "armv8-a": ["-march=armv8-a"],
  "armv8.2-a": ["-march=armv8.2-a+rcpc", "-mtune=neoverse-n1"],
  "x86-64-v2": ["-march=x86-64-v2"],
  "x86-64-v3": ["-march=x86-64-v3"],
};

/**
 * Rust's compiler takes CPU names, not architecture levels, and its `v8.2a` feature is unstable.
 * An Arm level is therefore the generic CPU plus the features Armv8.2-A makes mandatory that
 * rustc names stably, and RCpc as in C. Its only option to tune for a CPU, `-Ztune-cpu`, is
 * unstable, so Rust code is scheduled for the oldest CPU of the level.
 */
export const RUST_LEVEL: Readonly<Record<Level, readonly string[]>> = {
  "apple-m1": ["-Ctarget-cpu=apple-m1"],
  "armv8-a": ["-Ctarget-cpu=generic"],
  "armv8.2-a": [
    "-Ctarget-cpu=generic",
    "-Ctarget-feature=+crc,+lse,+rdm,+pan,+lor,+vh,+ras,+dpb,+rcpc",
  ],
  "x86-64-v2": ["-Ctarget-cpu=x86-64-v2"],
  "x86-64-v3": ["-Ctarget-cpu=x86-64-v3"],
};

export const CONTROL_FLOW: Readonly<Record<Platform["arch"], string>> = {
  arm64: "-mbranch-protection=standard",
  x64: "-fcf-protection=full",
};

const THIN_LTO = "-flto=thin";
const SANITIZE = "-fsanitize=address,undefined";
const SANITIZERS = [SANITIZE, "-fno-omit-frame-pointer", "-O1", "-g"];
const FORTIFY = "-D_FORTIFY_SOURCE=3";
const FRAME_POINTERS = ["-fno-omit-frame-pointer", "-mno-omit-leaf-frame-pointer"];

/**
 * Compile flags by kind on macOS and Linux.
 * - Debug is for daily work: lightly optimised, with assertions, and with frame pointers in every
 *   function, leaf functions too, so that a profiler can walk the stack without debug information.
 * - ASan is for sanitizer test runs and fuzzing. The ASan variants leave out `_FORTIFY_SOURCE`:
 *   fortified calls go to glibc's checked functions, which AddressSanitizer does not intercept.
 *   Every library carries the coverage instrumentation a fuzzer learns from, which links without
 *   libFuzzer: the sanitizer runtime defines its callbacks as weak functions that do nothing.
 *   Without sibling-call optimisation every frame appears in a report. UBSan reports and goes on;
 *   a fuzzer stops at the first report with `UBSAN_OPTIONS=halt_on_error=1`.
 * - Release is for shipping. `NDEBUG` turns C's `assert` off, which nothing else does: the
 *   builds add no flags of their own for a build type.
 */
export const UNIX_KIND: Readonly<Record<Kind, readonly string[]>> = {
  asan: [
    ...SANITIZERS,
    "-fsanitize=fuzzer-no-link",
    "-fno-optimize-sibling-calls",
    "-DQT_FORCE_ASSERTS",
  ],
  debug: ["-Og", "-g", ...FRAME_POINTERS, "-DQT_FORCE_ASSERTS", FORTIFY],
  release: ["-O2", THIN_LTO, "-DNDEBUG", FORTIFY, "-ffunction-sections", "-fdata-sections"],
};

export const UNIX_LINK_KIND: Readonly<Record<Kind, readonly string[]>> = {
  asan: SANITIZERS,
  debug: [],
  release: [THIN_LTO],
};

/**
 * The checks of libc++ by kind. Release has the fast mode, the checks that cost almost nothing
 * and stop out-of-bounds access. Debug adds the cheap checks of the extensive mode. ASan has the
 * debug mode, whose checks may be slow and which prints the failed check before it stops, where
 * the other modes only trap.
 */
export const LIBCXX_HARDENING: Readonly<Record<Kind, string>> = {
  asan: "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_DEBUG",
  debug: "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE",
  release: "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST",
};

/**
 * Rust links with `-nodefaultlibs`, and clang adds the sanitizer runtimes only when `-fsanitize=`
 * is on the link line, so the ASan variants pass it to the link; without it the instrumented
 * libraries leave `__asan_*` and `__ubsan_*` undefined. Debug Rust keeps frame pointers, as debug
 * C does.
 *
 * In a Linux release, the Rust crates and the C and C++ of the libraries are optimised together
 * by the linker. Not on macOS: rustc answers `-Clinker-plugin-lto` with `-plugin-opt=` options,
 * which lld takes but neither Apple's ld64 nor ld64.lld does, and nothing stops rustc from passing
 * them (rust-lang/rust#60059). There Rust is compiled to machine code, and ld64 still optimises
 * the libraries' C and C++ bitcode together through the toolchain's libLTO.
 */
const RUST_ASAN = [`-Clink-arg=${SANITIZE}`];
const RUST_DEBUG = ["-Cforce-frame-pointers=yes"];

export const UNIX_RUST_KIND: Readonly<
  Record<Exclude<Platform["os"], "windows">, Readonly<Record<Kind, readonly string[]>>>
> = {
  linux: { asan: RUST_ASAN, debug: RUST_DEBUG, release: ["-Clinker-plugin-lto"] },
  macos: { asan: RUST_ASAN, debug: RUST_DEBUG, release: [] },
};

export const NO_KIND_FLAGS: Readonly<Record<Kind, readonly string[]>> = {
  asan: [],
  debug: [],
  release: [],
};

/**
 * What the prefix is written as in debug information and file names. Headers under the prefix,
 * Qt's among them, expand `__FILE__` in inline functions, as `Q_ASSERT` does, so a program built
 * in debug would otherwise hold the build machine's prefix.
 */
export const PREFIX_NAME = "zganda-platform";

/**
 * The maps of the prefix and the build tree. A consumer may build inside its prefix. Where both
 * maps match a path, clang's debug information takes the later map and `__FILE__` the longer
 * one, so with the build tree's last both write such a path relative to the build tree.
 * Windows maps only the build tree: CMake builds name the prefix by its long name, which holds a
 * space, and each list of flags reaches a build as one string split at spaces.
 */
export const pathMaps = (prefix: string, buildRoot: string): string[] => [
  `-ffile-prefix-map=${prefix}=${PREFIX_NAME}`,
  `-ffile-prefix-map=${buildRoot}=.`,
];
