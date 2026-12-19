// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { NOTHING_STORED, everyEntry, named, sourcesWith } from "./plan-support";
import { type PlatformPlan, layersLeftOut, planPlatform } from "../src/plan";
import { expect, test } from "bun:test";
import { LAYERS } from "../src/layers";
import type { LayerName } from "../src/pins";
import { RefusalError } from "../src/lib";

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
  const planned = planPlatform("windows-arm64", "all", sourcesWith(NOTHING_STORED, { leftOut }));
  const entries = everyEntry(planned);
  expect(named(entries)).toEqual([
    "toolchain@windows-arm64",
    "base@windows-arm64-release-armv8.2-a",
  ]);
  expect(
    entries.flatMap((entry) => entry.below).filter((below) => leftOut.includes(below.layer)),
  ).toEqual([]);
  expect(planned.variants).toEqual([]);
});

test("no variant holding a left-out layer is planned, nor the data, and the host tools are", () => {
  const sources = sourcesWith(NOTHING_STORED, { leftOut: ["qtpdf"] });
  const planned = planPlatform("macos-arm64", "all", sources);
  expect(planned.variants).toEqual([]);
  expect(named(planned.tools)).toContain("qt-tools-rest@macos-arm64");
  expect(planned.data).toEqual([]);
});

/** Plans one variant while its qtpdf layer is left out. */
const planningIncomplete = (): PlatformPlan =>
  planPlatform(
    "windows-x64",
    "windows-x64-debug",
    sourcesWith(NOTHING_STORED, { leftOut: ["qtpdf"] }),
  );

test("a variant chosen by name that holds a left-out layer is refused, naming both", () => {
  expect(planningIncomplete).toThrow(RefusalError);
  expect(planningIncomplete).toThrow("windows-x64-debug");
  expect(planningIncomplete).toThrow("qtpdf");
});
