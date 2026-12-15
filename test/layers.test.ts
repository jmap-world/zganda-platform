// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BASE_WORLD,
  inputsIn,
  merged,
  removeRepos,
  sourcesOf,
  withAlpha,
} from "./identity-support";
import { LAYERS, closureOf, layerKey, layerNamed, layersOfVariant } from "../src/layers";
import { afterAll, expect, test } from "bun:test";
import { expectRefusal, sumOf } from "./pins-support";
import { gatherInputs, identityOf } from "../src/identity";
import { LAYER_NAMES } from "../src/pins";
import { RefusalError } from "../src/lib";
import { variantById } from "../src/platform";

afterAll(removeRepos);

const V3 = "linux-x64-release-x86-64-v3";

test("LAYERS holds the thirteen layers in build order, with their scope and direct edges", () => {
  expect(LAYERS.map((layer) => [layer.name, layer.scope, layer.below])).toEqual([
    ["toolchain", "platform", []],
    ["base", "variant", ["toolchain"]],
    ["icu", "variant", ["base"]],
    ["media", "variant", ["base"]],
    ["qt-tools-base", "platform", ["toolchain", "base", "icu"]],
    ["qt-tools-rest", "platform", ["qt-tools-base"]],
    ["qt-base", "variant", ["icu", "qt-tools-rest"]],
    ["qt-declarative", "variant", ["qt-base"]],
    ["qt-rest", "variant", ["media", "qt-declarative"]],
    ["qtpdf", "variant", ["qt-rest"]],
    ["kde", "variant", ["qt-rest"]],
    ["fonts", "all", []],
    ["dictionaries", "all", []],
  ]);
  expect(LAYERS.map((layer) => layer.name)).toEqual([...LAYER_NAMES]);
});

test("the host's Qt is keyed by platform and gathered from the baseline release variant", async () => {
  expect(layerKey(layerNamed("qt-tools-base"), variantById(V3))).toBe("linux-x64");
  expect(layerKey(layerNamed("qt-tools-rest"), variantById(V3))).toBe("linux-x64");
  const [fromV3, fromBaseline] = await Promise.all([
    inputsIn(BASE_WORLD, "qt-tools-base", V3),
    inputsIn(BASE_WORLD, "qt-tools-base", "linux-x64-release-x86-64-v2"),
  ]);
  expect(fromV3.environment["variant"]).toBe("linux-x64-release-x86-64-v2");
  expect(Object.keys(fromV3.below)).toContain("base@linux-x64-release-x86-64-v2");
  expect(identityOf(fromV3)).toBe(identityOf(fromBaseline));
});

test("fonts takes the key `all` and no variant", async () => {
  expect(layerKey(layerNamed("fonts"))).toBe("all");
  const inputs = await inputsIn(BASE_WORLD, "fonts");
  expect(inputs.key).toBe("all");
});

test("a layer built per variant refuses to be keyed without one", () => {
  expect(() => layerKey(layerNamed("kde"))).toThrow(RefusalError);
});

test("closureOf gives every layer beneath, in build order", () => {
  expect(closureOf("kde")).toEqual([
    "toolchain",
    "base",
    "icu",
    "media",
    "qt-tools-base",
    "qt-tools-rest",
    "qt-base",
    "qt-declarative",
    "qt-rest",
  ]);
  expect(closureOf("toolchain")).toEqual([]);
});

/** The `<layer>@<key>` of every layer of a variant. */
const keysOf = (id: string): string[] =>
  layersOfVariant(variantById(id)).map((entry) => `${entry.layer}@${entry.key}`);

test("a variant holds the fonts, and the dictionaries on Linux only", () => {
  expect(keysOf("linux-x64-debug")).toEqual([
    "toolchain@linux-x64",
    "base@linux-x64-debug",
    "icu@linux-x64-debug",
    "media@linux-x64-debug",
    "qt-tools-base@linux-x64",
    "qt-tools-rest@linux-x64",
    "qt-base@linux-x64-debug",
    "qt-declarative@linux-x64-debug",
    "qt-rest@linux-x64-debug",
    "qtpdf@linux-x64-debug",
    "kde@linux-x64-debug",
    "fonts@all",
    "dictionaries@all",
  ]);
  expect(keysOf("macos-arm64-debug")).toContain("fonts@all");
  expect(keysOf("macos-arm64-debug")).not.toContain("dictionaries@all");
});

test("gatherInputs refuses a Windows layer without its MSVC probe", async () => {
  const world = merged(BASE_WORLD, { probed: merged(BASE_WORLD.probed, { msvc: {} }) });
  const gathered = inputsIn(world, "base", "windows-arm64-debug");
  await expectRefusal(gathered, ["windows-arm64"]);
});

test("gatherInputs refuses a Linux layer without its apt probe", async () => {
  const world = merged(BASE_WORLD, { probed: merged(BASE_WORLD.probed, { apt: {} }) });
  const gathered = inputsIn(world, "kde", "linux-arm64-asan");
  await expectRefusal(gathered, ["linux-arm64"]);
});

test("gatherInputs refuses identities below that are not the direct edges", async () => {
  const sources = await sourcesOf(BASE_WORLD);
  const below = { [`icu@${V3}`]: "1", [`media@${V3}`]: "2" };
  const gathered = gatherInputs(
    layerNamed("qt-base"),
    Object.assign(sources, { below }),
    variantById(V3),
  );
  await expectRefusal(gathered, ["qt-tools-rest@linux-x64"]);
});

test("gatherInputs refuses a variant for a layer of every platform", async () => {
  const sources = await sourcesOf(BASE_WORLD);
  const gathered = gatherInputs(
    layerNamed("fonts"),
    Object.assign(sources, { below: {} }),
    variantById(V3),
  );
  await expectRefusal(gathered, ["fonts", "no variant"]);
});

test("gatherInputs calls only an absent patch file missing", async () => {
  const absent = withAlpha(BASE_WORLD, {
    patches: [{ file: "patches/alpha/gone.patch", sha256: sumOf("2") }],
  });
  await expectRefusal(inputsIn(absent, "base", V3), ["missing", "patches/alpha/gone.patch"]);
  const directory = withAlpha(BASE_WORLD, {
    patches: [{ file: "patches/alpha", sha256: sumOf("2") }],
  });
  const error: unknown = await inputsIn(directory, "base", V3).catch((error_: unknown) => error_);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(RefusalError);
});
