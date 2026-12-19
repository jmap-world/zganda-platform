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
const DARWIN = "toolchain/lib/clang/23/lib/darwin";
/** The sanitizer runtimes of the macOS release, each a `*_osx_dynamic.dylib`. */
const MACOS_SANITIZERS = 8;

test("every entry is for the toolchain layer and gives a reason", () => {
  for (const platform of ["macos-arm64", "windows-x64", "windows-arm64"] as const) {
    for (const entry of buildTimeOnly(LLVM, platform)) {
      expect(entry.layer).toBe("toolchain");
      expect(entry.reason).not.toBe("");
    }
  }
});

test("names only what each platform ships", () => {
  const macos = uncheckedPaths("toolchain", "macos-arm64", [LLVM]);
  expect(macos).toContain(`${DARWIN}/libclang_rt.tysan_osx_dynamic.dylib`);
  expect(macos.filter((path) => path.startsWith(DARWIN))).toHaveLength(MACOS_SANITIZERS);
  expect(macos).toContain("toolchain/bin/lld");
  expect(macos).toContain("toolchain/bin/llvm-readobj");
  expect(uncheckedPaths("toolchain", "windows-arm64", [LLVM]).toSorted()).toEqual([
    "toolchain/bin/llvm-nm.exe",
    "toolchain/bin/llvm-readobj.exe",
  ]);
});

test("names nothing of another layer, or of a layer without LLVM's release", () => {
  expect(uncheckedPaths("base", "macos-arm64", [LLVM])).toEqual([]);
  expect(uncheckedPaths("toolchain", "macos-arm64", [])).toEqual([]);
});

test("names neither libLTO nor a program the layer does not copy", () => {
  const macos = uncheckedPaths("toolchain", "macos-arm64", [LLVM]);
  for (const path of ["toolchain/lib/libLTO.dylib", "toolchain/bin/clang-23"]) {
    expect(macos).not.toContain(path);
  }
});
