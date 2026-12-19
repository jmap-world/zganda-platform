// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILD_TIMEOUT, REPO_ROOT, rejection, removeRoot, requestIn, root } from "./build-support";
import { type LayerBuild, buildComponent } from "../src/build-steps";
import { afterAll, expect, test } from "bun:test";
import { BUILDS_HERE } from "./build-host";
import { BUILD_PATHS } from "../src/build-paths";
import type { BuildContext } from "../src/recipes";
import { join } from "node:path/posix";
import { readPins } from "../src/pins";

/** A test that builds with the host's compilers, which a Linux runner does not run. */
const buildTest = test.skipIf(!BUILDS_HERE);

afterAll(removeRoot);

const STOP = "stop before the recipe runs";
const WINDOWS = BUILD_PATHS.windows.prefix;
const LONG = "C:/Program Files/zganda-platform";

/**
 * The prefix a component built with `build` is handed when the layer is built in the Windows
 * prefix, as its first hook sees it; the hook stops the build before anything is compiled.
 */
const prefixHandedTo = async (build: string): Promise<string> => {
  const request = await requestIn(`prefix-${build}`, { build });
  const [component] = await readPins(request.pinsDir, { forBuild: true });
  if (!component) {
    throw new Error("the fixture has no component");
  }
  let seen = "";
  const layerBuild: LayerBuild = {
    cache: request.cache,
    epoch: 0,
    hook: {
      beforeComponent: async (ctx: BuildContext): Promise<void> => {
        seen = ctx.prefix;
        await Promise.resolve();
        throw new Error(STOP);
      },
    },
    jobs: 1,
    layer: request.layer.name,
    prefix: WINDOWS,
    repoRoot: REPO_ROOT,
    work: join(root, `prefix-${build}`, "work"),
  };
  const error = await rejection(buildComponent(layerBuild, component));
  expect(String(error)).toContain(STOP);
  return seen;
};

buildTest.each(["cmake", "qt", "kde"])(
  "a %s component is handed the Windows prefix by its long name",
  async (build) => {
    expect(await prefixHandedTo(build)).toBe(LONG);
  },
  BUILD_TIMEOUT,
);

buildTest.each(["autotools", "meson", "configure"])(
  "a %s component is handed the Windows prefix by its short name",
  async (build) => {
    expect(await prefixHandedTo(build)).toBe(WINDOWS);
  },
  BUILD_TIMEOUT,
);
