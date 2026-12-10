// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILD_TIME_ONLY, isBuildTimeOnly } from "../src/checks/build-time";
import { expect, test } from "bun:test";

const LINUX_RUNTIMES = "toolchain/lib/clang/23/lib/x86_64-unknown-linux-gnu";

test("every entry is for the toolchain layer and gives a reason", () => {
  for (const entry of BUILD_TIME_ONLY) {
    expect(entry.layer).toBe("toolchain");
    expect(entry.reason).not.toBe("");
  }
});

test("names the toolchain layer's tools, sanitizer runtimes and macOS sanitizer dylibs", () => {
  for (const path of [
    "toolchain/bin/clang",
    "toolchain/bin/ld.lld",
    "toolchain/bin/llvm-readobj.exe",
    `${LINUX_RUNTIMES}/libclang_rt.asan.so`,
    "toolchain/lib/clang/23/lib/aarch64-unknown-linux-gnu/libclang_rt.ubsan_standalone.so",
    "toolchain/lib/clang/23/lib/darwin/libclang_rt.asan_osx_dynamic.dylib",
  ]) {
    expect(isBuildTimeOnly("toolchain", path)).toBe(true);
  }
});

test("names no file of another layer", () => {
  expect(isBuildTimeOnly("base", "toolchain/bin/clang")).toBe(false);
  expect(isBuildTimeOnly("qt", `${LINUX_RUNTIMES}/libclang_rt.asan.so`)).toBe(false);
});

test("names nothing the toolchain layer compiles itself, and nothing else", () => {
  for (const path of [
    "toolchain/lib/x86_64-unknown-linux-gnu/libc++.a",
    "toolchain/lib/x86_64-unknown-linux-gnu/libc++abi.a",
    "toolchain/lib/x86_64-unknown-linux-gnu/libunwind.a",
    `${LINUX_RUNTIMES}/clang_rt.crtbegin.o`,
    `${LINUX_RUNTIMES}/clang_rt.crtend.o`,
    "toolchain/lib/libLTO.dylib",
    "toolchain/bin/clang-23",
    "toolchain/bin/clangd",
    "bin/clang",
    "prefix/toolchain/bin/clang",
    `${LINUX_RUNTIMES}/libclang_rt.asan.so.1`,
    `${LINUX_RUNTIMES}/sub/libclang_rt.asan.so`,
    "toolchain/lib/clang/23/lib/darwin/libclang_rt.asan_osx_dynamic.dylib.bak",
  ]) {
    expect(isBuildTimeOnly("toolchain", path)).toBe(false);
  }
});
