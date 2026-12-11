// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { describe, expect, test } from "bun:test";
import { RECIPES } from "../src/recipes";
import { VARIANTS } from "../src/platform";
import { contextOf } from "./recipe-support";

describe.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
  "on %s",
  (_id, variant) => {
    test("every compiling recipe asks nasm for output without time stamps", () => {
      for (const build of ["autotools", "cmake", "configure", "meson"] as const) {
        const recipe = RECIPES[build];
        if (!recipe) {
          throw new Error(`no ${build} recipe`);
        }
        for (const step of recipe(contextOf(variant))) {
          expect(step.env).toMatchObject({ NASMENV: "--reproducible" });
        }
      }
    });
  },
);
