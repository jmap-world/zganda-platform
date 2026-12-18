// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LAYERS, type LayerSpec, layerNamed } from "../src/layers";
import { VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { TOOLCHAIN } from "./recipe-support";
import { join } from "node:path/posix";
import { layerBuildWith } from "../src/layer-build";
import { readEnvironment } from "../src/pins";

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));
const DEPS = "/zp/prefix";
const SDK = "/sdk/MacOSX.sdk";
const PYTHON = "/mise/python3";

const layerBuild = layerBuildWith({
  pythonOf: () => ({ python: PYTHON }),
  sdkOf: async () => {
    await Promise.resolve();
    return { sdk: SDK };
  },
});

/** The compilers and flags a layer's build of a variant is given. */
const compilingFor =
  (variant: Variant) =>
  async (layer: LayerSpec): Promise<readonly unknown[]> => {
    const request = {
      cache: "/zp/cache",
      deps: DEPS,
      layer,
      repoRoot: "/repo",
      toolchain: TOOLCHAIN,
      work: "/zp/work",
    };
    const { flags, toolchain } = await layerBuild(request, ENV, variant);
    return [flags, toolchain];
  };

describe("a layer's build settings", () => {
  test.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
    "for %s, give every layer the toolchain it is given and the variant's flags",
    async (_id, variant) => {
      const compilingOf = compilingFor(variant);
      const expected = await compilingOf(layerNamed("qt-base"));
      expect(expected).toContainEqual(TOOLCHAIN);
      await Promise.all(
        LAYERS.map(async (layer) => {
          expect(await compilingOf(layer)).toEqual(expected);
        }),
      );
    },
  );
});
