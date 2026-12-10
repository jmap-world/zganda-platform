// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BUILD_TIMEOUT,
  archiveOf,
  layer,
  plannedIdentity,
  platform,
  rejection,
  removeRoot,
  requestIn,
  root,
  variant,
} from "./build-support";
import { RefusalError, sha256File } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { buildLayer } from "../src/build";
import { identityOf } from "../src/identity";
import { join } from "node:path/posix";
import { readFile } from "node:fs/promises";
import { variantById } from "../src/platform";

afterAll(removeRoot);

test(
  "a layer's record holds the identity the plan computes, and the sum of its archive",
  async () => {
    const request = await requestIn("first");
    const record = await buildLayer(request);
    const inputs = await plannedIdentity(request.pinsDir);
    expect(record.identity).toBe(identityOf(inputs));
    expect(record.environment).toEqual(inputs.environment);
    const written = await readFile(join(request.out, `base-${variant.id}.record.json`), "utf8");
    expect(JSON.parse(written)).toEqual(record);
    expect(await sha256File(archiveOf(request, record))).toBe(record.archiveSha256);
  },
  BUILD_TIMEOUT,
);

/**
 * Two builds at the same prefix and work directory, as every layer job uses the fixed ones of
 * `BUILD_PATHS`, from different download caches into different output directories. Builds at
 * other paths are not compared: whether a compiler writes a path into its output is the
 * compiler's affair, and the command line cannot build anywhere but at the fixed paths.
 */
test(
  "a layer built twice from the same inputs gives the byte-identical archive",
  async () => {
    const prefix = join(root, "prefix");
    const firstRequest = await requestIn("once", { deps: prefix });
    const first = await buildLayer(firstRequest);
    const secondRequest = await requestIn("twice", { deps: prefix });
    const second = await buildLayer(secondRequest);
    const [one, two] = await Promise.all([
      readFile(archiveOf(firstRequest, first)),
      readFile(archiveOf(secondRequest, second)),
    ]);
    expect(secondRequest.cache).not.toBe(firstRequest.cache);
    expect(second.archiveSha256).toBe(first.archiveSha256);
    expect(two.equals(one)).toBe(true);
  },
  BUILD_TIMEOUT,
);

// On Windows, a run-time check that CMake added (`/RTC1`) fails beside the debug variant's `/O1`.
test(
  "the debug variant builds with the variant's flags alone",
  async () => {
    const debug = variantById(`${platform}-debug`);
    const request = await requestIn("debug", { built: debug });
    const record = await buildLayer(request);
    expect(record.key).toBe(debug.id);
    expect(record.layer).toBe(layer.name);
  },
  BUILD_TIMEOUT,
);

test("a component whose build system has no recipe is refused, naming it", async () => {
  const request = await requestIn("no-recipe", { build: "qt" });
  const error = await rejection(buildLayer(request));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("`qt`");
});
