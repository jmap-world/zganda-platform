// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  CONTAINER,
  IDENTITIES,
  NOTHING_STORED,
  everyEntry,
  fakeIdentity,
  named,
  sourcesWith,
} from "./plan-support";
import { PLATFORMS, variantsOf } from "../src/platform";
import {
  type PlanEntry,
  type PlatformPlan,
  type VariantPlan,
  planData,
  planPlatform,
} from "../src/plan";
import { expect, test } from "bun:test";
import type { Below } from "../src/below";
import type { LayerName } from "../src/pins";
import { RefusalError } from "../src/lib";

const NONE = 0;

const SOURCES = sourcesWith(NOTHING_STORED);
const VARIANT_LAYERS = [
  "base",
  "icu",
  "media",
  "qt-base",
  "qt-declarative",
  "qt-rest",
  "qtpdf",
  "kde",
];
/** A platform's host tools, as `<layer>@<key>`, with the id of its baseline release variant. */
const toolsOf = (platform: string, release: string): string[] =>
  ["toolchain", "base", "icu", "qt-tools-base", "qt-tools-rest"].map((layer) => {
    if (layer === "base" || layer === "icu") {
      return `${layer}@${release}`;
    }
    return `${layer}@${platform}`;
  });
const TOOLCHAIN_OF_MACOS = fakeIdentity("toolchain@macos-arm64");

/** The one variant of a plan for one variant. */
const onlyVariant = (planned: Readonly<PlatformPlan>): VariantPlan => {
  const [variant, ...rest] = planned.variants;
  if (!variant || rest.length > NONE) {
    throw new Error("the plan does not hold exactly one variant");
  }
  return variant;
};

/** The entry of one layer in a list of entries. */
const entryNamed = (entries: readonly PlanEntry[], layer: LayerName): PlanEntry => {
  const found = entries.find((entry) => entry.layer === layer);
  if (!found) {
    throw new Error(`no entry of ${layer}`);
  }
  return found;
};

test("a platform's plan holds its host tools, its variants' own layers, and the data", () => {
  const planned = planPlatform("macos-arm64", "all", SOURCES);
  expect(planned.platform).toBe("macos-arm64");
  expect(named(planned.tools)).toEqual(toolsOf("macos-arm64", "macos-arm64-release-apple-m1"));
  expect(planned.variants.map((variant) => variant.variant)).toEqual(
    variantsOf("macos-arm64").map((variant) => variant.id),
  );
  for (const variant of planned.variants) {
    expect(named(variant.layers)).toEqual(
      VARIANT_LAYERS.map((layer) => `${layer}@${variant.variant}`),
    );
    expect(variant).toMatchObject({ runner: PLATFORMS["macos-arm64"].runner });
    expect(variant).not.toHaveProperty("container");
  }
  expect(named(planned.data)).toEqual(["fonts@all"]);
});

test("a platform's plan names no other platform, and each entry has its identity", () => {
  for (const entry of everyEntry(planPlatform("macos-arm64", "all", SOURCES))) {
    expect(entry.identity).toBe(IDENTITIES.get(`${entry.layer}@${entry.key}`) ?? "");
    expect(named([entry, ...entry.below]).join(" ")).not.toMatch(/linux|windows/u);
  }
});

test("a variant's smoke test is given every layer the variant is made of, in build order", () => {
  const variant = onlyVariant(planPlatform("macos-arm64", "macos-arm64-debug", SOURCES));
  expect(named(variant.smoke)).toEqual([
    "toolchain@macos-arm64",
    "base@macos-arm64-debug",
    "icu@macos-arm64-debug",
    "media@macos-arm64-debug",
    "qt-tools-base@macos-arm64",
    "qt-tools-rest@macos-arm64",
    "qt-base@macos-arm64-debug",
    "qt-declarative@macos-arm64-debug",
    "qt-rest@macos-arm64-debug",
    "qtpdf@macos-arm64-debug",
    "kde@macos-arm64-debug",
    "fonts@all",
  ]);
  for (const layer of variant.smoke) {
    expect(layer.identity).toBe(fakeIdentity(`${layer.layer}@${layer.key}`));
  }
});

test("one Linux variant is planned alone in the container, its data layers outside it", () => {
  const planned = planPlatform("linux-x64", "linux-x64-debug", SOURCES);
  expect(onlyVariant(planned)).toMatchObject({
    container: CONTAINER,
    variant: "linux-x64-debug",
  });
  expect(named(planned.data)).toEqual(["fonts@all", "dictionaries@all"]);
  for (const entry of [...planned.tools, ...onlyVariant(planned).layers]) {
    expect(entry).toMatchObject({ container: CONTAINER, runner: PLATFORMS["linux-x64"].runner });
  }
  const shared = PLATFORMS["linux-arm64"].runner;
  expect(planned.data.map((entry) => entry.container ?? entry.runner)).toEqual([shared, shared]);
});

test("below holds every layer the build unpacks, keyed for the entry's variant, in build order", () => {
  const planned = planPlatform("linux-x64", "linux-x64-debug", SOURCES);
  const kde = entryNamed(onlyVariant(planned).layers, "kde");
  expect(named(kde.below)).toEqual([
    "toolchain@linux-x64",
    "base@linux-x64-debug",
    "icu@linux-x64-debug",
    "media@linux-x64-debug",
    "qt-tools-base@linux-x64",
    "qt-tools-rest@linux-x64",
    "qt-base@linux-x64-debug",
    "qt-declarative@linux-x64-debug",
    "qt-rest@linux-x64-debug",
  ]);
  const rest = entryNamed(planned.tools, "qt-tools-rest");
  expect(rest.variant).toBe("linux-x64-release-x86-64-v2");
  expect(named(rest.below)).toEqual([
    "toolchain@linux-x64",
    "base@linux-x64-release-x86-64-v2",
    "icu@linux-x64-release-x86-64-v2",
    "qt-tools-base@linux-x64",
  ]);
});

test("with no variant chosen, only the host tools are planned", () => {
  const planned = planPlatform("windows-x64", "none", SOURCES);
  expect(named(planned.tools)).toEqual(toolsOf("windows-x64", "windows-x64-release-x86-64-v2"));
  expect(planned.variants).toEqual([]);
  expect(planned.data).toEqual([]);
  for (const entry of planned.tools) {
    expect(entry).not.toHaveProperty("container");
  }
});

/** Plans Windows x64 with a variant of Linux x64. */
const planningAnotherPlatforms = (): PlatformPlan =>
  planPlatform("windows-x64", "linux-x64-debug", SOURCES);

test("a variant of another platform is refused, naming the platform's variants", () => {
  expect(planningAnotherPlatforms).toThrow(RefusalError);
  expect(planningAnotherPlatforms).toThrow(
    variantsOf("windows-x64")
      .map((variant) => variant.id)
      .join(", "),
  );
});

/** Whether a layer is macOS's toolchain at the identity the plan computes for it. */
const isToolchainOfMacos = (layer: Readonly<Below>): boolean =>
  layer.layer === "toolchain" && layer.identity === TOOLCHAIN_OF_MACOS;

test("a stored layer is not built, and the layers above still list it below them", () => {
  const planned = planPlatform("macos-arm64", "macos-arm64-debug", sourcesWith(isToolchainOfMacos));
  expect(named(everyEntry(planned).filter((entry) => !entry.build))).toEqual([
    "toolchain@macos-arm64",
  ]);
  const base = entryNamed(onlyVariant(planned).layers, "base");
  expect(base.below).toEqual([
    { identity: TOOLCHAIN_OF_MACOS, key: "macos-arm64", layer: "toolchain" },
  ]);
});

/** Whether a layer is a toolchain at an identity the plan does not compute. */
const isOlderToolchain = (layer: Readonly<Below>): boolean =>
  layer.layer === "toolchain" && layer.identity === fakeIdentity("an older toolchain");

test("a layer stored at another identity is built", () => {
  const planned = planPlatform("macos-arm64", "none", sourcesWith(isOlderToolchain));
  expect(planned.tools.every((entry) => entry.build)).toBe(true);
});

test("with nothing stored, as in a cold plan, every entry is built", () => {
  expect(
    everyEntry(planPlatform("linux-arm64", "all", SOURCES)).every((entry) => entry.build),
  ).toBe(true);
  expect(planData(IDENTITIES, NOTHING_STORED).every((entry) => entry.build)).toBe(true);
});

test("the data layers are planned once, with nothing below and no variant", () => {
  const data = planData(IDENTITIES, NOTHING_STORED);
  expect(named(data)).toEqual(["fonts@all", "dictionaries@all"]);
  for (const entry of data) {
    expect(entry).toMatchObject({ below: [], identity: fakeIdentity(`${entry.layer}@all`) });
    expect(entry).not.toHaveProperty("variant");
  }
  const stored = planData(IDENTITIES, (layer) => layer.layer === "fonts");
  expect(stored.map((entry) => entry.build)).toEqual([false, true]);
});
