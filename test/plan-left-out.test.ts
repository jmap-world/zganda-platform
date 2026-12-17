// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CONTAINER, NOTHING_STORED, everyEntry, named, sourcesWith } from "./plan-support";
import { type PlatformPlan, layersLeftOut, planPlatform } from "../src/plan";
import { expect, test } from "bun:test";
import { LAYERS } from "../src/layers";
import type { LayerName } from "../src/pins";
import { RefusalError } from "../src/lib";
import { variantsOf } from "../src/platform";

/** A pin of a layer: only its layer is read. */
const pinOf = (layer: LayerName): { layers: LayerName[] } => ({ layers: [layer] });

test("a layer with no pinned component is left out, and so is every layer built on it", () => {
  const out = layersLeftOut([pinOf("toolchain"), pinOf("base"), pinOf("qt-base"), pinOf("fonts")]);
  expect(out).toEqual([
    "icu",
    "media",
    "qt-tools-base",
    "qt-tools-rest",
    "qt-base",
    "qt-declarative",
    "qt-rest",
    "qtpdf",
    "kde",
    "dictionaries",
  ]);
});

test("toolchain and base stay in while they have pins, and nothing is left out when all do", () => {
  const out = layersLeftOut([pinOf("toolchain"), pinOf("base")]);
  expect(out).not.toContain("toolchain");
  expect(out).not.toContain("base");
  expect(layersLeftOut(LAYERS.map((layer) => pinOf(layer.name)))).toEqual([]);
});

test("a layer left out appears nowhere in the plan, nor does a variant holding it", () => {
  const leftOut = layersLeftOut([pinOf("toolchain"), pinOf("base"), pinOf("fonts")]);
  const placement = { container: CONTAINER, leftOut };
  const planned = planPlatform("linux-arm64", "all", sourcesWith(NOTHING_STORED, placement));
  const entries = everyEntry(planned);
  expect(named(entries)).toEqual(["toolchain@linux-arm64", "base@linux-arm64-release-armv8-a"]);
  expect(
    entries.flatMap((entry) => entry.below).filter((below) => leftOut.includes(below.layer)),
  ).toEqual([]);
  expect(planned.variants).toEqual([]);
});

test("a variant holding a left-out layer is not planned, and the others are", () => {
  const placement = { container: CONTAINER, leftOut: ["dictionaries"] as const };
  const sources = sourcesWith(NOTHING_STORED, placement);
  const linux = planPlatform("linux-x64", "all", sources);
  expect(linux.variants).toEqual([]);
  expect(linux.data).toEqual([]);
  const macos = planPlatform("macos-arm64", "all", sources).variants;
  expect(macos.map((entry) => entry.variant)).toEqual(
    variantsOf("macos-arm64").map((variant) => variant.id),
  );
});

/** Plans one Linux variant while its dictionaries layer is left out. */
const planningIncomplete = (): PlatformPlan =>
  planPlatform(
    "linux-x64",
    "linux-x64-debug",
    sourcesWith(NOTHING_STORED, { container: CONTAINER, leftOut: ["dictionaries"] }),
  );

test("a variant chosen by name that holds a left-out layer is refused, naming both", () => {
  expect(planningIncomplete).toThrow(RefusalError);
  expect(planningIncomplete).toThrow("linux-x64-debug");
  expect(planningIncomplete).toThrow("dictionaries");
});
