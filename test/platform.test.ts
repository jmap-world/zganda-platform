// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, hostPlatform, variantById, variantsOf } from "../src/platform";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";

const NONE = 0;
const WINDOWS_X64_VARIANT_COUNT = 3;

const unknownVariant = (): unknown => variantById("windows-x64-release-x86-64-v4");

test("the platforms are macOS arm64, Windows x64 and Windows arm64", () => {
  expect(Object.keys(PLATFORMS).toSorted()).toEqual([
    "macos-arm64",
    "windows-arm64",
    "windows-x64",
  ]);
});

test("there are seven variants with exactly the expected ids", () => {
  expect(VARIANTS.map((variant) => variant.id)).toEqual([
    "macos-arm64-release-apple-m1",
    "macos-arm64-debug",
    "windows-x64-release-x86-64-v2",
    "windows-x64-release-x86-64-v3",
    "windows-x64-debug",
    "windows-arm64-release-armv8.2-a",
    "windows-arm64-debug",
  ]);
});

test("debug variants use the platform baseline", () => {
  expect(PLATFORMS["windows-x64"].baseline).toBe("x86-64-v2");
  expect(PLATFORMS["windows-arm64"].baseline).toBe("armv8.2-a");
  expect(PLATFORMS["macos-arm64"].baseline).toBe("apple-m1");
  const nonRelease = VARIANTS.filter((variant) => variant.kind !== "release");
  expect(nonRelease.length).toBeGreaterThan(NONE);
  for (const variant of nonRelease) {
    expect(variant.level).toBe(PLATFORMS[variant.platform].baseline);
  }
});

test("platforms name their runners", () => {
  expect(PLATFORMS["macos-arm64"].runner).toBe("macos-26");
  expect(PLATFORMS["windows-x64"].runner).toBe("windows-2025");
  expect(PLATFORMS["windows-arm64"].runner).toBe("windows-11-arm");
});

test("variantById finds a variant", () => {
  expect(variantById("windows-x64-release-x86-64-v3")).toEqual({
    id: "windows-x64-release-x86-64-v3",
    kind: "release",
    level: "x86-64-v3",
    platform: "windows-x64",
  });
});

test("variantById refuses an unknown id and names the valid ones", () => {
  expect(unknownVariant).toThrow(RefusalError);
  expect(unknownVariant).toThrow("windows-x64-release-x86-64-v3");
});

test("variantsOf returns the variants of one platform", () => {
  expect(
    variantsOf("macos-arm64")
      .map((variant) => variant.id)
      .toSorted(),
  ).toEqual(["macos-arm64-debug", "macos-arm64-release-apple-m1"]);
  expect(variantsOf("windows-x64")).toHaveLength(WINDOWS_X64_VARIANT_COUNT);
});

test("hostPlatform names the platform of a Node platform and architecture", () => {
  expect(hostPlatform({ arch: "arm64", platform: "darwin" })).toBe("macos-arm64");
  expect(hostPlatform({ arch: "x64", platform: "win32" })).toBe("windows-x64");
  expect(hostPlatform({ arch: "arm64", platform: "win32" })).toBe("windows-arm64");
});

test("hostPlatform refuses a machine that is none of the platforms", () => {
  expect(() => hostPlatform({ arch: "x64", platform: "darwin" })).toThrow(RefusalError);
  expect(() => hostPlatform({ arch: "x64", platform: "linux" })).toThrow(RefusalError);
});
