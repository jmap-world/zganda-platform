// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildSystem, Component } from "../pins";
import type { Recipe } from "./common";
import { RefusalError } from "../lib";
import { autotools } from "./autotools";
import { cmake } from "./cmake";
import { configure } from "./configure";
import { dataRecipe } from "./data";
import { kde } from "./kde";
import { llvmRelease } from "./llvm-release";
import { meson } from "./meson";
import { openssl } from "./openssl";
import { qt } from "./qt";

export type { BuildContext, FlagsView, Recipe, Step } from "./common";
export { compiledFor } from "./qt";

/** The recipe of each build system that has one. */
export const RECIPES: Readonly<Partial<Record<BuildSystem, Recipe>>> = {
  autotools,
  cmake,
  configure,
  data: dataRecipe,
  kde,
  "llvm-release": llvmRelease,
  meson,
  openssl,
  qt,
};

/** The recipe a component is built with, or a refusal naming its build system. */
export const recipeOf = (component: Readonly<Component>): Recipe => {
  const { [component.build]: recipe } = RECIPES;
  if (!recipe) {
    const known = Object.keys(RECIPES).toSorted().join(", ");
    throw new RefusalError(
      `\`${component.name}\` is built with \`${component.build}\`, which has no recipe; the recipes are ${known}`,
    );
  }
  return recipe;
};
