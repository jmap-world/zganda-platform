// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BASE_WORLD,
  LOCK,
  MISE,
  type World,
  identitiesOf,
  merged,
  removeRepos,
  repoOf,
  withComponent,
  withDpkg,
  withFile,
  withMsvc,
  withTool,
} from "./identity-support";
import { afterAll, expect, test } from "bun:test";
import { changed, expectRefusal, sumOf } from "./pins-support";
import type { Component } from "../src/pins";
import { EXCLUDED_MODULES } from "./component-fixture";
import { OS_ONLY } from "../src/identity";
import type { Os } from "../src/platform";
import { file } from "bun";
import { isTable } from "../src/toml-table";
import { join } from "node:path/posix";
import { messageOf } from "../src/lib";
import { readRepository } from "../src/build-code";
import { runtimePackages } from "../src/runtime-packages";

afterAll(removeRepos);

const IDENTITY_COUNT = 137;
const NONE = 0;
const LAST = -1;
const ONE = 1;
const TWO = 2;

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

test("identities scoped to a platform are its keys and those of `all`, unchanged", async () => {
  const [all, scoped] = await Promise.all([
    identitiesOf(BASE_WORLD),
    identitiesOf(BASE_WORLD, ["linux-arm64"]),
  ]);
  const wanted = [...all.keys()].filter((key) => /@(?:linux-arm64|all$)/u.test(key));
  expect(wanted.length).toBeGreaterThan(NONE);
  expect([...scoped.keys()].toSorted()).toEqual(wanted.toSorted());
  for (const [key, identity] of scoped) {
    expect(identity).toBe(all.get(key) ?? "");
  }
});

test("an apt package changes only the layers whose jobs install it, and those above", async () => {
  const keys = await differing(BASE_WORLD, withDpkg(BASE_WORLD, "libdbus-1-dev", "1.14.10-5"));
  expect(keys).toContain("qt-base@linux-x64-debug");
  expect(keys).toContain("kde@linux-x64-release-x86-64-v3");
  for (const key of keys) {
    expect(key).toMatch(/^(?:qt-base|qt-declarative|qt-rest|qtpdf|kde)@linux-x64-/u);
  }
});

test("a dependency changes only the layers whose apt closure holds it, and those above", async () => {
  const keys = await differing(BASE_WORLD, withDpkg(BASE_WORLD, "libsystemd0", "255.4-1ubuntu8.7"));
  expect(keys).toContain("qt-base@linux-x64-debug");
  for (const key of keys) {
    expect(key).toMatch(/^(?:qt-base|qt-declarative|qt-rest|qtpdf|kde)@linux-x64-/u);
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
  const keys = await differing(
    BASE_WORLD,
    withMsvc(BASE_WORLD, { windowsSdkVersion: "10.0.26200.0" }),
  );
  expect(keys).toContain("toolchain@windows-x64");
  expect(keys).toContain("kde@windows-x64-release-x86-64-v3");
  for (const key of keys) {
    expect(key).toMatch(/@windows-x64/u);
  }
});

test.each([
  ["src/sbom/model.ts", "export const model = 2;\n"],
  ["src/plan.ts", "export const plan = 2;\n"],
  ["src/plan-platform.ts", "export const plan = 2;\n"],
  ...EXCLUDED_MODULES.map((path) => [path, "export const changed = true;\n"] as const),
  [
    "mise.toml",
    changed(MISE, '"aqua:rhysd/actionlint" = "1.7.12"', '"aqua:rhysd/actionlint" = "1.7.13"'),
  ],
])("changing %s leaves every identity unchanged", async (path, content) => {
  const keys = await differing(BASE_WORLD, withFile(BASE_WORLD, path, content));
  expect(keys).toHaveLength(NONE);
});

const SYSTEMS: readonly Os[] = ["linux", "macos", "windows"];

test.each(SYSTEMS.filter((os) => OS_ONLY[os].length > NONE))(
  "changing a file only %s uses changes that system's identities and the `all` ones alone",
  async (os) => {
    const [path = ""] = OS_ONLY[os];
    const all = await identitiesOf(BASE_WORLD);
    const keys = await differing(BASE_WORLD, withFile(BASE_WORLD, path, "export const x = 2;\n"));
    const wanted = [...all.keys()].filter((key) => key.includes(`@${os}-`) || key.endsWith("@all"));
    expect(keys.some((key) => key.includes(`@${os}-`))).toBe(true);
    expect(keys.toSorted()).toEqual(wanted.toSorted());
  },
);

test("changing build code that no system owns changes every identity", async () => {
  const keys = await differing(
    BASE_WORLD,
    withFile(BASE_WORLD, "src/flags.ts", "export const level = 2;\n"),
  );
  expect(keys).toHaveLength(IDENTITY_COUNT);
});

test("a file one system owns that git does not track is refused, by its path", async () => {
  const [path = ""] = OS_ONLY.windows;
  const tracked = Object.fromEntries(
    Object.entries(BASE_WORLD.files).filter(([name]: readonly [string, string]) => name !== path),
  );
  const world = merged(BASE_WORLD, { files: tracked, untracked: { [path]: "x\n" } });
  await expectRefusal(identitiesOf(world), [path]);
});

test("a file that more than one system owns is refused, naming it once", async () => {
  const root = await repoOf(BASE_WORLD.files);
  const path = "src/flags.ts";
  const reading = readRepository(root, { linux: [path], macos: [path], windows: [path] });
  await expectRefusal(reading, [path]);
  const message = await reading.then(() => "", messageOf);
  expect(message.split(path)).toHaveLength(TWO);
});

test("a file git tracks that is not build code is refused when listed for one system", async () => {
  const root = await repoOf(BASE_WORLD.files);
  const [path = ""] = EXCLUDED_MODULES;
  await expectRefusal(readRepository(root, { linux: [], macos: [path], windows: [] }), [path]);
});

test("every file listed for one system is build code of this repository", async () => {
  const repository = await readRepository(join(import.meta.dir, ".."));
  for (const os of SYSTEMS) {
    for (const path of OS_ONLY[os]) {
      expect(Object.keys(repository.systems[os])).toContain(path);
    }
  }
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

test.each([
  ["a run-time package", '"packer@1.0.0", "", {', '"packer@1.0.1", "", {'],
  ["a package a run-time package needs", '"sha512-helper"', '"sha512-other"'],
])("a new version of %s changes every identity", async (_what, from, to) => {
  const keys = await differing(
    BASE_WORLD,
    withFile(BASE_WORLD, "bun.lock", changed(LOCK, from, to)),
  );
  expect(keys).toHaveLength(IDENTITY_COUNT);
});

test("a new version of a development package changes no identity", async () => {
  const lock = changed(LOCK, '"linter@2.0.0"', '"linter@2.1.0"');
  expect(await differing(BASE_WORLD, withFile(BASE_WORLD, "bun.lock", lock))).toHaveLength(NONE);
});

/** A JSON file of the repository, as a table. */
const jsonAt = async (...path: readonly string[]): Promise<Readonly<Record<string, unknown>>> => {
  const found: unknown = await file(join(import.meta.dir, "..", ...path)).json();
  if (!isTable(found)) {
    throw new TypeError(`${path.join("/")} is not a JSON object`);
  }
  return found;
};

test("package.json's only run-time dependency is tar-stream, with no optional or peer ones", async () => {
  const manifest = await jsonAt("package.json");
  const { dependencies } = manifest;
  expect(isTable(dependencies) && Object.keys(dependencies)).toEqual(["tar-stream"]);
  expect(manifest).not.toHaveProperty("optionalDependencies");
  expect(manifest).not.toHaveProperty("peerDependencies");
});

/**
 * The directory, under the repository, of the package at a lock key. A key such as
 * `bare-fs/bare-path` names a package nested under the one that needs it, and a scoped name
 * (`@scope/name`) is two parts of the key.
 */
const installedPath = (key: string): string[] => {
  const names: string[] = [];
  for (const part of key.split("/")) {
    const last = names.at(LAST) ?? "";
    if (last.startsWith("@") && !last.includes("/")) {
      names.splice(LAST, ONE, `${last}/${part}`);
    } else {
      names.push(part);
    }
  }
  return names.flatMap((name) => ["node_modules", name]);
};

test("installedPath finds nested and scoped packages", () => {
  expect(installedPath("bare-fs/bare-path")).toEqual([
    "node_modules",
    "bare-fs",
    "node_modules",
    "bare-path",
  ]);
  expect(installedPath("parent/@scope/name")).toEqual([
    "node_modules",
    "parent",
    "node_modules",
    "@scope/name",
  ]);
});

test("the packages hashed are those installed for package.json's dependencies", async () => {
  const packages = await runtimePackages(join(import.meta.dir, ".."));
  const installed = await Promise.all(
    Object.keys(packages).map(async (key) => {
      const { version } = await jsonAt(...installedPath(key), "package.json");
      return [key, `${String(version)} ${String(packages[key]).split(" ").at(LAST)}`];
    }),
  );
  expect(Object.fromEntries(installed)).toEqual(packages);
  expect(Object.keys(packages)).toContain("tar-stream");
  expect(Object.keys(packages)).toContain("streamx");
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
