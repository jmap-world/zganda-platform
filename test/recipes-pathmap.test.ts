// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { expect, test } from "bun:test";
import { RECIPES } from "../src/recipes";
import { contextOf } from "./recipe-support";

const WINDOWS_PREFIX = "C:/Program Files/zganda-platform";
/** A word as `cl` reads it: a quoted run, spaces and all, or a run of non-spaces. */
const WORD = /"[^"]*"|\S+/gu;

/** The value of the definition `-D<name>=` among a configure step's arguments. */
const definitionOf = (args: readonly string[], name: string): string => {
  const start = `-D${name}=`;
  if (!args.some((arg) => arg.startsWith(start))) {
    throw new Error(`no ${start} among the arguments`);
  }
  return (args.find((arg) => arg.startsWith(start)) ?? "").slice(start.length);
};

/** The words `cl` reads from the Debug C and C++ flags of a variant built in the Windows prefix. */
const debugCompileWords = (variant: Variant): string[][] => {
  const recipe = RECIPES.cmake;
  if (!recipe) {
    throw new Error("no cmake recipe");
  }
  const [configure] = recipe(Object.assign(contextOf(variant), { prefix: WINDOWS_PREFIX }));
  if (!configure) {
    throw new Error("the cmake recipe has no steps");
  }
  return ["C", "CXX"].map((language) =>
    (definitionOf(configure.cmd, `CMAKE_${language}_FLAGS_DEBUG`).match(WORD) ?? []).map((word) =>
      word.replaceAll('"', ""),
    ),
  );
};

const isWindowsDebug = (variant: Variant): boolean =>
  PLATFORMS[variant.platform].os === "windows" && variant.kind === "debug";

test("the cmake recipe gives a Windows debug build maps of the prefix, by both its names", () => {
  const windowsDebug = VARIANTS.filter((variant) => isWindowsDebug(variant));
  expect(windowsDebug).not.toEqual([]);
  for (const variant of windowsDebug) {
    for (const words of debugCompileWords(variant)) {
      expect(words.toSorted()).toEqual([
        "/pathmap:C:/PROGRA~1/zganda-platform=zganda-platform",
        `/pathmap:${WINDOWS_PREFIX}=zganda-platform`,
      ]);
    }
  }
});

test("the cmake recipe leaves the Debug flags empty in every other variant", () => {
  for (const variant of VARIANTS.filter((each) => !isWindowsDebug(each))) {
    expect(debugCompileWords(variant)).toEqual([[], []]);
  }
});
