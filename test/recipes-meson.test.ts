// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BARE, contextOf } from "./recipe-support";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { expect, test } from "bun:test";
import { RECIPES } from "../src/recipes";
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

/** The command of the meson recipe's last step for a variant. */
const lastCommand = (variant: Variant): readonly string[] => {
  const { meson } = RECIPES;
  if (!meson) {
    throw new Error("no meson recipe");
  }
  const steps = meson(contextOf(variant));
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

test("elsewhere the meson recipe renames nothing", () => {
  expect(lastCommand(variantOn("linux")).join(" ")).not.toContain("meson-names");
  expect(lastCommand(variantOn("macos")).join(" ")).not.toContain("meson-names");
});
