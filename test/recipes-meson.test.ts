// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BARE, TOOLCHAIN, contextOf } from "./recipe-support";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { expect, test } from "bun:test";
import { RECIPES } from "../src/recipes";
import type { Step } from "../src/recipes/common";
import { file } from "bun";
import path from "node:path";

const NEXT = 1;

const variantOn = (os: string): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === os);
  if (!found) {
    throw new Error(`VARIANTS has no ${os} variant`);
  }
  return found;
};

/** The meson recipe's steps for a variant. */
const stepsOf = (variant: Variant): Step[] => {
  const { meson } = RECIPES;
  if (!meson) {
    throw new Error("no meson recipe");
  }
  return meson(contextOf(variant));
};

/** The command of the meson recipe's last step for a variant. */
const lastCommand = (variant: Variant): readonly string[] => {
  const steps = stepsOf(variant);
  const { [steps.length - NEXT]: last } = steps;
  if (!last) {
    throw new Error("the meson recipe has no steps");
  }
  return last.cmd;
};

test("on Windows the meson recipe ends by renaming static libraries for MSVC's linker", async () => {
  const [, script = "", build] = lastCommand(variantOn("windows"));
  expect(path.isAbsolute(script)).toBe(true);
  expect(await file(script).exists()).toBe(true);
  expect(script.replaceAll("\\", "/")).toEndWith("/src/meson-names.ts");
  expect(build).toBe(BARE.build);
});

test("on macOS the meson recipe renames nothing", () => {
  expect(lastCommand(variantOn("macos")).join(" ")).not.toContain("meson-names");
});

/** The `meson setup` step of a variant's build. */
const setupOf = (variant: Variant): readonly string[] => {
  const found = stepsOf(variant).find((step) => step.cmd[NEXT] === "setup");
  if (!found) {
    throw new Error("the meson recipe has no setup step");
  }
  return found.cmd;
};

const WINDOWS_ARM64 = VARIANTS.find((variant) => variant.platform === "windows-arm64");
const WINDOWS_X64 = VARIANTS.find((variant) => variant.platform === "windows-x64");

/** The windows-arm64 variant, whose Meson builds run gas-preprocessor. */
const windowsArm64 = (): Variant => {
  if (!WINDOWS_ARM64) {
    throw new Error("VARIANTS has no windows-arm64 variant");
  }
  return WINDOWS_ARM64;
};

/** The command of the first step of a variant's Meson build. */
const firstCommand = (variant: Variant): readonly string[] => {
  const [first] = stepsOf(variant);
  if (!first) {
    throw new Error("the meson recipe has no steps");
  }
  return first.cmd;
};

test("on Windows on Arm, Meson runs gas-preprocessor with MSYS2's Perl, named by path", () => {
  const [, script = "", native = "", name, perl, gaspp] = firstCommand(windowsArm64());
  expect(script.replaceAll("\\", "/")).toEndWith("/src/meson-native.ts");
  expect([name, perl, gaspp]).toEqual([
    "gas-preprocessor.pl",
    "D:/zp/tools/msys2/msys64/usr/bin/perl.exe",
    "D:/zp/tools/gas-preprocessor/gas-preprocessor.pl",
  ]);
  const setup = setupOf(windowsArm64());
  expect(setup[setup.indexOf(native) - NEXT]).toBe("--native-file");
});

test("Meson is given no gas-preprocessor where none is installed", () => {
  for (const variant of [WINDOWS_X64, variantOn("macos")]) {
    if (!variant) {
      throw new Error("VARIANTS lacks a variant");
    }
    expect(stepsOf(variant).flatMap((step) => step.cmd)).not.toContain("gas-preprocessor.pl");
  }
});

test("on Windows Meson archives with lib's reproducible options, and /LTCG in release", () => {
  const windows = VARIANTS.filter((variant) => PLATFORMS[variant.platform].os === "windows");
  const archivers = windows.flatMap((variant) =>
    stepsOf(variant).map((step) => `${variant.kind} ${step.env["AR"] ?? ""}`),
  );
  expect(new Set(archivers)).toEqual(
    new Set([`debug "${TOOLCHAIN.ar}" /Brepro`, `release "${TOOLCHAIN.ar}" /LTCG /Brepro`]),
  );
});

test("on macOS Meson archives with the toolchain's archiver alone", () => {
  for (const step of stepsOf(variantOn("macos"))) {
    expect(step.env).toMatchObject({ AR: TOOLCHAIN.ar });
  }
});
