// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LAYERS, baselineOf, layerKey } from "../src/layers";
import { PLATFORMS, VARIANTS, variantsOf } from "../src/platform";
import {
  type Placement,
  type PlanEntry,
  type PlanSources,
  type PlatformPlan,
  type Stored,
  type VariantPlan,
  layersLeftOut,
  planData,
  planPlatform,
} from "../src/plan";
import { expect, test } from "bun:test";
import type { Below } from "../src/below";
import { CryptoHasher } from "bun";
import type { LayerName } from "../src/pins";
import { RefusalError } from "../src/lib";

const CONTAINER =
  "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391";

/** A made-up identity of one `<layer>@<key>`, distinct for each. */
const fakeIdentity = (key: string): string => new CryptoHasher("sha256").update(key).digest("hex");

/** An identity for every layer and key, as `allIdentities` returns them. */
const IDENTITIES = new Map(
  LAYERS.flatMap((layer) => {
    if (layer.scope === "all") {
      return [`${layer.name}@all`];
    }
    if (layer.scope === "platform") {
      return Object.values(PLATFORMS).map(
        (platform) => `${layer.name}@${layerKey(layer, baselineOf(platform.id))}`,
      );
    }
    return VARIANTS.map((variant) => `${layer.name}@${variant.id}`);
  }).map((key) => [key, fakeIdentity(key)]),
);

const NOTHING_STORED: Stored = () => false;
const PLACEMENT = { container: CONTAINER, leftOut: [] };
const NONE = 0;

/** What a platform is planned from, with the stored layers and the placement given. */
const sourcesWith = (stored: Stored, placement: Readonly<Placement> = PLACEMENT): PlanSources => ({
  identities: IDENTITIES,
  placement,
  stored,
});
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

/** Each entry as `<layer>@<key>`. */
const named = (entries: readonly Readonly<{ layer: string; key: string }>[]): string[] =>
  entries.map(({ key, layer }) => `${layer}@${key}`);

/** Every entry of a platform's plan: the tools, the data and each variant's layers. */
const everyEntry = (planned: Readonly<PlatformPlan>): PlanEntry[] => [
  ...planned.tools,
  ...planned.data,
  ...planned.variants.flatMap((variant) => variant.layers),
];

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

test("one Linux variant is planned alone, in the container, with both data layers", () => {
  const planned = planPlatform("linux-x64", "linux-x64-debug", SOURCES);
  expect(onlyVariant(planned)).toMatchObject({
    container: CONTAINER,
    variant: "linux-x64-debug",
  });
  expect(named(planned.data)).toEqual(["fonts@all", "dictionaries@all"]);
  for (const entry of [...planned.tools, ...onlyVariant(planned).layers]) {
    expect(entry).toMatchObject({ container: CONTAINER, runner: PLATFORMS["linux-x64"].runner });
  }
});

test("every platform plans its data layers on one Linux runner, outside the container", () => {
  for (const { id } of Object.values(PLATFORMS)) {
    const { data } = planPlatform(id, "all", SOURCES);
    expect(data.length).toBeGreaterThan(NONE);
    for (const entry of data) {
      expect(entry.runner).toBe(PLATFORMS["linux-arm64"].runner);
      expect(entry).not.toHaveProperty("container");
    }
  }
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
