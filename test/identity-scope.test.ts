// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BASE_WORLD,
  MISE,
  type World,
  identitiesOf,
  merged,
  removeRepos,
  withComponent,
  withDpkg,
  withFile,
  withMsvc,
  withTool,
} from "./identity-support";
import { afterAll, expect, test } from "bun:test";
import { changed, sumOf } from "./pins-support";
import type { Component } from "../src/pins";
import { EXCLUDED_MODULES } from "./component-fixture";
import { file } from "bun";
import { join } from "node:path/posix";

afterAll(removeRepos);

const IDENTITY_COUNT = 102;
const NONE = 0;

/** The `<layer>@<key>` entries whose identity differs between the two worlds. */
const differing = async (first: World, second: World): Promise<string[]> => {
  const [before, after] = await Promise.all([identitiesOf(first), identitiesOf(second)]);
  expect([...after.keys()]).toEqual([...before.keys()]);
  return [...before.keys()].filter((key) => before.get(key) !== after.get(key));
};

test("allIdentities returns one distinct identity for every layer and key", async () => {
  const identities = await identitiesOf(BASE_WORLD);
  expect(identities.size).toBe(IDENTITY_COUNT);
  expect(new Set(identities.values()).size).toBe(IDENTITY_COUNT);
});

test("an apt package changes only the layers whose jobs install it, and those above", async () => {
  const keys = await differing(BASE_WORLD, withDpkg(BASE_WORLD, "libdbus-1-dev", "1.14.10-5"));
  expect(keys).toContain("qt@linux-x64-debug");
  expect(keys).toContain("kde@linux-x64-release-x86-64-v3");
  for (const key of keys) {
    expect(key).toMatch(/^(?:qt|qtpdf|kde)@linux-x64-/u);
  }
});

test("a dependency changes only the layers whose apt closure holds it, and those above", async () => {
  const keys = await differing(BASE_WORLD, withDpkg(BASE_WORLD, "libsystemd0", "255.4-1ubuntu8.7"));
  expect(keys).toContain("qt@linux-x64-debug");
  for (const key of keys) {
    expect(key).toMatch(/^(?:qt|qtpdf|kde)@linux-x64-/u);
  }
});

test("a package that no layer's apt closure holds changes no identity", async () => {
  const keys = await differing(
    BASE_WORLD,
    withDpkg(BASE_WORLD, "zlib1g", "1:1.3.dfsg-3.1ubuntu2.2"),
  );
  expect(keys).toHaveLength(NONE);
});

test("a [[tool]] changes only the layers of its jobs and those above, on its platforms", async () => {
  const keys = await differing(BASE_WORLD, withTool(BASE_WORLD, "pkgconf", { version: "3.0.12" }));
  expect(keys).toContain("base@macos-arm64-debug");
  expect(keys).toContain("kde@windows-arm64-debug");
  for (const key of keys) {
    expect(key).not.toMatch(/@linux-|^toolchain@|@all$/u);
  }
});

test("the apt probe of linux-x64 changes no other platform's identity", async () => {
  const keys = await differing(BASE_WORLD, withDpkg(BASE_WORLD, "libc6", "2.39-0ubuntu8.5"));
  expect(keys).toContain("toolchain@linux-x64");
  for (const key of keys) {
    expect(key).toMatch(/@linux-x64/u);
  }
});

test("the MSVC probe of windows-x64 changes no other platform's identity", async () => {
  const keys = await differing(BASE_WORLD, withMsvc(BASE_WORLD, { msvcFullVersion: "195237030" }));
  expect(keys).toContain("toolchain@windows-x64");
  expect(keys).toContain("kde@windows-x64-release-x86-64-v3");
  for (const key of keys) {
    expect(key).toMatch(/@windows-x64/u);
  }
});

test.each([
  ["src/sbom/model.ts", "export const model = 2;\n"],
  ["src/plan.ts", "export const plan = 2;\n"],
  ...EXCLUDED_MODULES.map((path) => [path, "export const changed = true;\n"] as const),
  [
    "mise.toml",
    changed(MISE, '"aqua:rhysd/actionlint" = "1.7.12"', '"aqua:rhysd/actionlint" = "1.7.13"'),
  ],
])("changing %s leaves every identity unchanged", async (path, content) => {
  const keys = await differing(BASE_WORLD, withFile(BASE_WORLD, path, content));
  expect(keys).toHaveLength(NONE);
});

test("a file under src/ that git does not track changes no identity", async () => {
  const world = merged(BASE_WORLD, { untracked: { "src/scratch.ts": "export const x = 1;\n" } });
  expect(await differing(BASE_WORLD, world)).toHaveLength(NONE);
});

const DESCRIPTIONS: readonly (readonly [string, Readonly<Partial<Component>>])[] = [
  ["license", { license: "GPL-2.0-only" }],
  ["purl", { purl: "pkg:generic/alpha@9" }],
  ["cpe", { cpe: "cpe:2.3:a:other:alpha:9:*:*:*:*:*:*:*" }],
  ["producer", { producer: "Someone Else" }],
  ["url", { url: "https://mirror.example.org/alpha-{version}.tar.xz" }],
];

test.each(DESCRIPTIONS)(
  "changing a component's %s leaves every identity unchanged",
  async (_field, change) => {
    const world = merged(BASE_WORLD, {
      pins: BASE_WORLD.pins.map((entry) => merged(entry, change)),
    });
    expect(await differing(BASE_WORLD, world)).toHaveLength(NONE);
  },
);

test("package.json has no runtime dependencies, which the build code would load", async () => {
  const manifest: unknown = await file(join(import.meta.dir, "..", "package.json")).json();
  expect(manifest).not.toHaveProperty("dependencies");
  expect(manifest).not.toHaveProperty("optionalDependencies");
  expect(manifest).not.toHaveProperty("peerDependencies");
});

test("changing a component asset's download address leaves every identity unchanged", async () => {
  const world = withComponent(BASE_WORLD, "delta", {
    assets: {
      "linux-arm64": { sha256: sumOf("d"), url: "https://mirror.example.org/delta-a.tar.xz" },
      "linux-x64": { sha256: sumOf("e"), url: "https://mirror.example.org/delta-x.tar.xz" },
    },
  });
  expect(await differing(BASE_WORLD, world)).toHaveLength(NONE);
});
