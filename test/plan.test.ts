// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, spawn } from "bun";
import { LAYERS, baselineOf, layerKey } from "../src/layers";
import { type LayerName, readEnvironment } from "../src/pins";
import { PLATFORMS, VARIANTS } from "../src/platform";
import { type PlanEntry, layersLeftOut, plan } from "../src/plan";
import { afterAll, expect, test } from "bun:test";
import { dirWith, removeDirs } from "./pins-support";
import type { BlockedPlatform } from "../src/blocked";
import { join } from "node:path/posix";

afterAll(removeDirs);

const CONTAINER =
  "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391";
const NONE = 0;
const ONE = 1;
const FAILURE = 1;
const ROOT = join(import.meta.dir, "..");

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

const entryOf = (entries: readonly Readonly<PlanEntry>[], key: string): PlanEntry => {
  const found = entries.find((entry) => entry.key === key);
  if (!found) {
    throw new Error(`no entry of key ${key}`);
  }
  return found;
};

const NOTHING = new Set<string>();
const PLACEMENT = { blocked: [], container: CONTAINER, leftOut: [] };

test("with nothing published, every entry is built", () => {
  const planned = plan(IDENTITIES, NOTHING, PLACEMENT);
  const entries = Object.values(planned).flat();
  expect(entries).toHaveLength(IDENTITIES.size);
  expect(entries.every((entry) => entry.build)).toBe(true);
  for (const entry of entries) {
    expect(entry.identity).toBe(IDENTITIES.get(`${entry.layer}@${entry.key}`) ?? "");
  }
});

test("a published layer is not built again, and its dependants still unpack it", () => {
  const toolchain = fakeIdentity("toolchain@macos-arm64");
  const planned = plan(IDENTITIES, new Set([`toolchain@macos-arm64#${toolchain}`]), PLACEMENT);
  expect(entryOf(planned.toolchain, "macos-arm64").build).toBe(false);
  expect(entryOf(planned.toolchain, "linux-x64").build).toBe(true);
  expect(entryOf(planned.base, "macos-arm64-debug").below).toContainEqual({
    identity: toolchain,
    key: "macos-arm64",
    layer: "toolchain",
  });
});

test("a layer published with another identity is built", () => {
  const other = fakeIdentity("an older toolchain");
  const planned = plan(IDENTITIES, new Set([`toolchain@macos-arm64#${other}`]), PLACEMENT);
  expect(entryOf(planned.toolchain, "macos-arm64").build).toBe(true);
});

test("below holds every layer the build unpacks, keyed for the entry's variant, in build order", () => {
  const planned = plan(IDENTITIES, NOTHING, PLACEMENT);
  const kde = entryOf(planned.kde, "linux-x64-debug");
  expect(kde.below.map((below) => `${below.layer}@${below.key}`)).toEqual([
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
  for (const below of kde.below) {
    expect(below.identity).toBe(fakeIdentity(`${below.layer}@${below.key}`));
  }
  const tools = entryOf(planned["qt-tools-base"], "linux-x64");
  expect(tools.variant).toBe("linux-x64-release-x86-64-v2");
  expect(tools.below.map((below) => below.key)).toEqual([
    "linux-x64",
    "linux-x64-release-x86-64-v2",
    "linux-x64-release-x86-64-v2",
  ]);
});

test("fonts and dictionaries run once, on Linux arm64, with nothing below and no variant", () => {
  const planned = plan(IDENTITIES, NOTHING, PLACEMENT);
  for (const entries of [planned.fonts, planned.dictionaries]) {
    expect(entries).toHaveLength(ONE);
    expect(entries[NONE]).toMatchObject({ below: [], key: "all", runner: "ubuntu-26.04-arm" });
    expect(entries[NONE]).not.toHaveProperty("variant");
    expect(entries[NONE]).not.toHaveProperty("container");
  }
});

test("qt-tools-rest is built on qt-tools-base and what it is built on", () => {
  const planned = plan(IDENTITIES, NOTHING, PLACEMENT);
  const rest = entryOf(planned["qt-tools-rest"], "linux-x64");
  expect(rest.variant).toBe("linux-x64-release-x86-64-v2");
  expect(rest.below.map((below) => `${below.layer}@${below.key}`)).toEqual([
    "toolchain@linux-x64",
    "base@linux-x64-release-x86-64-v2",
    "icu@linux-x64-release-x86-64-v2",
    "qt-tools-base@linux-x64",
  ]);
});

test("the entries of a blocked platform are absent", () => {
  const blocked: BlockedPlatform[] = [
    {
      component: "qtpdf",
      platform: "windows-arm64",
      reason: "does not build",
      since: "2026-12-10",
    },
  ];
  const planned = plan(IDENTITIES, NOTHING, { blocked, container: CONTAINER, leftOut: [] });
  const entries = Object.values(planned).flat();
  expect(entries.filter((entry) => entry.key.startsWith("windows-arm64"))).toEqual([]);
  expect(entries.filter((entry) => entry.key.startsWith("windows-x64")).length).toBeGreaterThan(
    NONE,
  );
  expect(planned.fonts).toHaveLength(ONE);
});

test("Linux entries run in the pinned container, and the others on the runner itself", () => {
  const planned = plan(IDENTITIES, NOTHING, PLACEMENT);
  const entries = Object.values(planned).flat();
  const linux = entries.filter((entry) => entry.key.startsWith("linux-"));
  expect(linux.length).toBeGreaterThan(NONE);
  for (const entry of linux) {
    expect(entry.container).toBe(CONTAINER);
  }
  for (const entry of entries.filter((other) => !linux.includes(other))) {
    expect(entry).not.toHaveProperty("container");
  }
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

test("a layer left out has an empty list, and the others are planned as before", () => {
  const leftOut = layersLeftOut([pinOf("toolchain"), pinOf("base")]);
  const planned = plan(IDENTITIES, NOTHING, { blocked: [], container: CONTAINER, leftOut });
  expect(Object.keys(planned).toSorted()).toEqual(LAYERS.map((layer) => layer.name).toSorted());
  expect(planned.toolchain).toHaveLength(Object.keys(PLATFORMS).length);
  expect(planned.base).toHaveLength(VARIANTS.length);
  for (const name of leftOut) {
    expect(planned[name]).toEqual([]);
  }
});

const MSVC = {
  msvcFullVersion: "195237029",
  vcToolsVersion: "14.52.37029",
  windowsSdkVersion: "10.0.26100.0",
};
const APT = {
  closures: { "libc6-dev": ["libc6", "libc6-dev"] },
  packages: { libc6: "2.39", "libc6-dev": "2.39" },
};

/** Runs the plan command on a probe and returns its exit code and both streams. */
const planCommand = async (
  probed: unknown,
): Promise<{ code: number; stdout: string; stderr: string }> => {
  const dir = await dirWith({ "probed.json": JSON.stringify(probed) });
  const child = spawn({
    cmd: ["bun", "src/plan.ts", "--probed", join(dir, "probed.json")],
    cwd: ROOT,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  return { code, stderr, stdout };
};

/** A complete probe of the four runners, with every `[[apt]]` package of the real pins. */
const fullProbe = (names: readonly string[]): unknown => {
  const apt = {
    closures: Object.fromEntries(names.map((name) => [name, [name]])),
    packages: Object.fromEntries(names.map((name) => [name, "1.0"])),
  };
  return {
    apt: { "linux-arm64": apt, "linux-x64": apt },
    msvc: { "windows-arm64": MSVC, "windows-x64": MSVC },
  };
};

test("the plan command puts Linux jobs in pins/environment.toml's container", async () => {
  const env = await readEnvironment(join(ROOT, "pins"));
  const { code, stderr, stdout } = await planCommand(fullProbe(env.apt.map((entry) => entry.name)));
  expect(stderr).toBe(
    "plan: leaving out layers with nothing to build: qtpdf, kde, fonts, dictionaries\n",
  );
  expect(code).toBe(NONE);
  const containers: string[] = [];
  for (const match of stdout.matchAll(/"container": "(?<image>[^"]+)"/gu)) {
    containers.push(match[ONE] ?? "");
  }
  expect(containers.length).toBeGreaterThan(NONE);
  expect(new Set(containers)).toEqual(new Set([env.linuxContainer]));
});

test.each([
  [
    "windows-arm64",
    { apt: { "linux-arm64": APT, "linux-x64": APT }, msvc: { "windows-x64": MSVC } },
  ],
  [
    "windows-x64",
    { apt: { "linux-arm64": APT, "linux-x64": APT }, msvc: { "windows-arm64": MSVC } },
  ],
  [
    "linux-x64",
    { apt: { "linux-arm64": APT }, msvc: { "windows-arm64": MSVC, "windows-x64": MSVC } },
  ],
  [
    "linux-arm64",
    { apt: { "linux-x64": APT }, msvc: { "windows-arm64": MSVC, "windows-x64": MSVC } },
  ],
])("the plan command refuses a probe without %s", async (missing: string, probed: unknown) => {
  const { code, stderr } = await planCommand(probed);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain(missing);
  expect(stderr).toContain("probe");
});
