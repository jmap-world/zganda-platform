// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins } from "../src/pins";
import { buildTimeOnly, uncheckedPaths } from "../src/checks/build-time";
import { expect, test } from "bun:test";

const PINS = await readPins("pins", { forBuild: true });
const found = PINS.find((entry) => entry.build === "llvm-release");
if (!found) {
  throw new Error("pins/ has no llvm-release component");
}
const LLVM: Component = found;
const LINUX_X64 = "toolchain/lib/clang/23/lib/x86_64-unknown-linux-gnu";
const LINUX_ARM64 = "toolchain/lib/clang/23/lib/aarch64-unknown-linux-gnu";
const DARWIN = "toolchain/lib/clang/23/lib/darwin";
/** The sanitizer runtimes of the macOS release, each a `*_osx_dynamic.dylib`. */
const MACOS_SANITIZERS = 8;

test("every entry is for the toolchain layer and gives a reason", () => {
  for (const platform of ["linux-x64", "linux-arm64", "macos-arm64", "windows-x64"] as const) {
    for (const entry of buildTimeOnly(LLVM, platform)) {
      expect(entry.layer).toBe("toolchain");
      expect(entry.reason).not.toBe("");
    }
  }
});

test("names the programs and the sanitizer runtimes of Linux x64, exactly", () => {
  const paths = uncheckedPaths("toolchain", "linux-x64", [LLVM]);
  for (const path of [
    "toolchain/bin/clang",
    "toolchain/bin/ld.lld",
    "toolchain/bin/llvm-readobj",
    `${LINUX_X64}/libclang_rt.asan.so`,
    `${LINUX_X64}/libclang_rt.dyndd.so`,
    `${LINUX_X64}/libclang_rt.hwasan_aliases.so`,
    `${LINUX_X64}/libclang_rt.nsan.so`,
  ]) {
    expect(paths).toContain(path);
  }
});

test("names only what each platform ships", () => {
  const arm = uncheckedPaths("toolchain", "linux-arm64", [LLVM]);
  expect(arm).toContain(`${LINUX_ARM64}/libclang_rt.tsan.so`);
  expect(arm).not.toContain(`${LINUX_ARM64}/libclang_rt.dyndd.so`);
  expect(arm).not.toContain("toolchain/bin/lld");
  const macos = uncheckedPaths("toolchain", "macos-arm64", [LLVM]);
  expect(macos).toContain(`${DARWIN}/libclang_rt.tysan_osx_dynamic.dylib`);
  expect(macos.filter((path) => path.startsWith(DARWIN))).toHaveLength(MACOS_SANITIZERS);
  expect(macos).toContain("toolchain/bin/lld");
  expect(macos).not.toContain("toolchain/bin/ld.lld");
  expect(uncheckedPaths("toolchain", "windows-arm64", [LLVM]).toSorted()).toEqual([
    "toolchain/bin/llvm-nm.exe",
    "toolchain/bin/llvm-readobj.exe",
  ]);
});

test("names nothing of another layer, or of a layer without LLVM's release", () => {
  expect(uncheckedPaths("base", "linux-x64", [LLVM])).toEqual([]);
  expect(uncheckedPaths("toolchain", "linux-x64", [])).toEqual([]);
});

test("names nothing the toolchain layer compiles itself, nor Scudo, nor libLTO", () => {
  const all = (["linux-x64", "linux-arm64", "macos-arm64"] as const).flatMap((platform) =>
    uncheckedPaths("toolchain", platform, [LLVM]),
  );
  for (const path of [
    "toolchain/lib/x86_64-unknown-linux-gnu/libc++.a",
    "toolchain/lib/x86_64-unknown-linux-gnu/libc++abi.a",
    "toolchain/lib/x86_64-unknown-linux-gnu/libunwind.a",
    `${LINUX_X64}/clang_rt.crtbegin.o`,
    `${LINUX_X64}/clang_rt.crtend.o`,
    `${LINUX_X64}/libclang_rt.scudo_standalone.so`,
    `${LINUX_ARM64}/libclang_rt.scudo_standalone.so`,
    "toolchain/lib/libLTO.dylib",
    "toolchain/bin/clang-23",
  ]) {
    expect(all).not.toContain(path);
  }
});
