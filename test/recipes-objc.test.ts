// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { describe, expect, test } from "bun:test";
import { RECIPES } from "../src/recipes";

const CONFIGS = ["RELEASE", "RELWITHDEBINFO", "DEBUG"];

/** The arguments of the cmake recipe's configure step. */
const configureArgs = (variant: Variant): readonly string[] => {
  const recipe = RECIPES.cmake;
  if (!recipe) {
    throw new Error("no cmake recipe");
  }
  const [configure] = recipe(contextOf(variant));
  if (!configure) {
    throw new Error("the cmake recipe has no steps");
  }
  return configure.cmd;
};

const isMacos = (variant: Variant): boolean => PLATFORMS[variant.platform].os === "macos";

describe.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
  "the cmake recipe for %s",
  (_id, variant) => {
    const args = configureArgs(variant);

    test.if(isMacos(variant))(
      "compiles Objective-C and Objective-C++ with the compilers and flags of C and C++",
      () => {
        const flags = flagsOf(variant);
        for (const arg of [
          `-DCMAKE_OBJC_COMPILER=${TOOLCHAIN.cc}`,
          `-DCMAKE_OBJCXX_COMPILER=${TOOLCHAIN.cxx}`,
          `-DCMAKE_OBJC_FLAGS=${flags.cflags.join(" ")}`,
          `-DCMAKE_OBJCXX_FLAGS=${flags.cxxflags.join(" ")}`,
          ...CONFIGS.flatMap((config) => [
            `-DCMAKE_OBJC_FLAGS_${config}=`,
            `-DCMAKE_OBJCXX_FLAGS_${config}=`,
          ]),
        ]) {
          expect(args).toContain(arg);
        }
      },
    );

    test.if(!isMacos(variant))("names no Objective-C setting off macOS", () => {
      expect(args.filter((arg) => arg.startsWith("-DCMAKE_OBJC"))).toEqual([]);
    });
  },
);
