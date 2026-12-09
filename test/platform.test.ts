// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, hostPlatform, variantById, variantsOf } from "../src/platform";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";

const NONE = 0;
const LINUX_X64_VARIANT_COUNT = 4;

const unknownVariant = (): unknown => variantById("linux-x64-release-x86-64-v4");

const EXPECTED_IDS = [
  "linux-arm64-asan",
  "linux-arm64-debug",
  "linux-arm64-release-armv8-a",
  "linux-arm64-release-armv8.2-a",
  "linux-x64-asan",
  "linux-x64-debug",
  "linux-x64-release-x86-64-v2",
  "linux-x64-release-x86-64-v3",
  "macos-arm64-debug",
  "macos-arm64-release-apple-m1",
  "windows-arm64-debug",
  "windows-arm64-release-armv8.2-a",
  "windows-x64-debug",
  "windows-x64-release-x86-64-v2",
  "windows-x64-release-x86-64-v3",
];

test("there are fifteen variants with exactly the expected ids", () => {
  expect(VARIANTS).toHaveLength(EXPECTED_IDS.length);
  expect(VARIANTS.map((variant) => variant.id).toSorted()).toEqual(EXPECTED_IDS);
});

test("debug and asan variants use the platform baseline", () => {
  expect(PLATFORMS["linux-x64"].baseline).toBe("x86-64-v2");
  expect(PLATFORMS["windows-x64"].baseline).toBe("x86-64-v2");
  expect(PLATFORMS["linux-arm64"].baseline).toBe("armv8-a");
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
  expect(PLATFORMS["linux-x64"].runner).toBe("ubuntu-26.04");
  expect(PLATFORMS["linux-arm64"].runner).toBe("ubuntu-26.04-arm");
  expect(PLATFORMS["windows-x64"].runner).toBe("windows-2025");
  expect(PLATFORMS["windows-arm64"].runner).toBe("windows-11-arm");
});

test("asan variants exist on Linux only", () => {
  const asan = VARIANTS.filter((variant) => variant.kind === "asan");
  expect(asan.map((variant) => PLATFORMS[variant.platform].os)).toEqual(["linux", "linux"]);
});

test("variantById finds a variant", () => {
  expect(variantById("linux-x64-release-x86-64-v3")).toEqual({
    id: "linux-x64-release-x86-64-v3",
    kind: "release",
    level: "x86-64-v3",
    platform: "linux-x64",
  });
});

test("variantById refuses an unknown id and names the valid ones", () => {
  expect(unknownVariant).toThrow(RefusalError);
  expect(unknownVariant).toThrow("linux-x64-release-x86-64-v3");
});

test("variantsOf returns the variants of one platform", () => {
  expect(
    variantsOf("macos-arm64")
      .map((variant) => variant.id)
      .toSorted(),
  ).toEqual(["macos-arm64-debug", "macos-arm64-release-apple-m1"]);
  expect(variantsOf("linux-x64")).toHaveLength(LINUX_X64_VARIANT_COUNT);
});

test("hostPlatform names the platform of a Node platform and architecture", () => {
  expect(hostPlatform({ arch: "arm64", platform: "darwin" })).toBe("macos-arm64");
  expect(hostPlatform({ arch: "x64", platform: "linux" })).toBe("linux-x64");
  expect(hostPlatform({ arch: "arm64", platform: "win32" })).toBe("windows-arm64");
});

test("hostPlatform refuses a machine that is none of the platforms", () => {
  expect(() => hostPlatform({ arch: "x64", platform: "darwin" })).toThrow(RefusalError);
});
