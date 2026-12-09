// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BASE_WORLD,
  MISE,
  type World,
  identitiesOf,
  inputsIn,
  merged,
  removeRepos,
  withAlpha,
  withApt,
  withBuildTool,
  withFile,
  withMsvc,
  withTool,
} from "./identity-support";
import { BUILD_TOOLS, identityOf } from "../src/identity";
import { afterAll, expect, test } from "bun:test";
import { changed, sumOf } from "./pins-support";

afterAll(removeRepos);

const LINUX = "linux-x64-release-x86-64-v2";
const MACOS = "macos-arm64-debug";
const WINDOWS = "windows-x64-debug";
const IDENTITY_COUNT = 102;
const NONE = 0;

const identityIn = async (world: World, variant: string): Promise<string> => {
  const inputs = await inputsIn(world, "base", variant);
  return identityOf(inputs);
};

interface Change {
  readonly what: string;
  readonly variant: string;
  readonly change: (world: World) => World;
}

const CHANGES: readonly Change[] = [
  {
    change: (world) => withAlpha(world, { version: "1.2.4" }),
    variant: LINUX,
    what: "a component's version",
  },
  {
    change: (world) => withAlpha(world, { sha256: sumOf("9") }),
    variant: LINUX,
    what: "a component's sha256",
  },
  {
    change: (world) => withAlpha(world, { options: ["-DCOMMON=OFF"] }),
    variant: LINUX,
    what: "one option",
  },
  {
    change: (world) => withAlpha(world, { optionsBy: { linux: ["-DOS=other"] } }),
    variant: LINUX,
    what: "one option of the operating system",
  },
  {
    change: (world) =>
      withAlpha(world, { patches: [{ file: "patches/alpha/fix.patch", sha256: sumOf("a") }] }),
    variant: LINUX,
    what: "a patch's sha256",
  },
  {
    change: (world) => withFile(world, "patches/alpha/fix.patch", "--- a/x\n+++ b/y\n"),
    variant: LINUX,
    what: "a patch file's content",
  },
  {
    change: (world) => withFile(world, "src/flags.ts", "export const level = 2;\n"),
    variant: LINUX,
    what: "one byte of a BUILD_CODE file",
  },
  {
    change: (world) => withFile(world, "src/recipes/new.ts", ""),
    variant: LINUX,
    what: "a new BUILD_CODE file",
  },
  {
    change: (world) => merged(world, { belowSeed: "second" }),
    variant: LINUX,
    what: "an identity below",
  },
  {
    change: (world) =>
      merged(world, {
        env: merged(world.env, { linuxContainer: `ubuntu:24.04@sha256:${sumOf("b")}` }),
      }),
    variant: LINUX,
    what: "the container digest",
  },
  {
    change: (world) => merged(world, { env: merged(world.env, { xcode: "26.7" }) }),
    variant: MACOS,
    what: "the Xcode version",
  },
  {
    change: (world) =>
      merged(world, { env: merged(world.env, { sourceDateEpoch: 1_767_225_601 }) }),
    variant: LINUX,
    what: "source_date_epoch",
  },
  ...BUILD_TOOLS.map((name): Change => ({
    change: (world) => withBuildTool(world, name),
    variant: LINUX,
    what: `the version of build tool ${name}`,
  })),
  {
    change: (world) => withTool(world, "generator", { version: "2.2" }),
    variant: LINUX,
    what: "the version of a [[tool]] the layer's jobs install",
  },
  {
    change: (world) =>
      withTool(world, "generator", {
        assets: {
          "linux-x64": { sha256: sumOf("c"), url: "https://example.org/gen-{version}.zip" },
        },
      }),
    variant: LINUX,
    what: "the sha256 of a [[tool]] the layer's jobs install",
  },
  {
    change: (world) => withTool(world, "pkgconf", { version: "3.0.12" }),
    variant: MACOS,
    what: "the version of a [[tool]] of the layer's platform",
  },
  {
    change: (world) => withMsvc(world, { vcToolsVersion: "14.52.37030" }),
    variant: WINDOWS,
    what: "vcToolsVersion",
  },
  {
    change: (world) => withMsvc(world, { windowsSdkVersion: "10.0.26200.0" }),
    variant: WINDOWS,
    what: "windowsSdkVersion",
  },
  {
    change: (world) => withMsvc(world, { msvcFullVersion: "195237030" }),
    variant: WINDOWS,
    what: "msvcFullVersion",
  },
  {
    change: (world) => withApt(world, { "libc6-dev": "2.39-0ubuntu8.5" }),
    variant: LINUX,
    what: "the installed version of an apt package the layer's jobs install",
  },
];

test.each(CHANGES.map((entry) => [entry.what, entry] as const))(
  "changing %s alone gives a new identity",
  async (_what, { change, variant }) => {
    const [before, after] = await Promise.all([
      identityIn(BASE_WORLD, variant),
      identityIn(change(BASE_WORLD), variant),
    ]);
    expect(after).not.toBe(before);
  },
);

test("changing the key alone gives a new identity", async () => {
  const inputs = await inputsIn(BASE_WORLD, "base", LINUX);
  const rekeyed = merged(inputs, { key: "linux-x64-release-x86-64-v3" });
  expect(identityOf(rekeyed)).not.toBe(identityOf(inputs));
});

/** The record with its keys in the opposite order. */
const reversed = (record: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.keys(record)
      .toReversed()
      .map((key) => [key, record[key] ?? ""]),
  );

test("identityOf does not depend on the order of the keys", async () => {
  const inputs = await inputsIn(BASE_WORLD, "base", WINDOWS);
  const reordered = {
    below: reversed(inputs.below),
    environment: reversed(inputs.environment),
    files: reversed(inputs.files),
    key: inputs.key,
    layer: inputs.layer,
    pins: inputs.pins,
  };
  expect(Object.keys(reordered.files)).not.toEqual(Object.keys(inputs.files));
  expect(Object.keys(reordered.environment)).not.toEqual(Object.keys(inputs.environment));
  expect(identityOf(reordered)).toBe(identityOf(inputs));
});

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
  const keys = await differing(BASE_WORLD, withApt(BASE_WORLD, { "libdbus-1-dev": "1.14.10-5" }));
  expect(keys).toContain("qt@linux-x64-debug");
  expect(keys).toContain("kde@linux-x64-release-x86-64-v3");
  for (const key of keys) {
    expect(key).toMatch(/^(?:qt|qtpdf|kde)@linux-x64-/u);
  }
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
  const keys = await differing(BASE_WORLD, withApt(BASE_WORLD, { "libc6-dev": "2.39-9" }));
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
  [
    "mise.toml",
    changed(MISE, '"aqua:rhysd/actionlint" = "1.7.12"', '"aqua:rhysd/actionlint" = "1.7.13"'),
  ],
])("changing %s leaves every identity unchanged", async (path, content) => {
  const keys = await differing(BASE_WORLD, withFile(BASE_WORLD, path, content));
  expect(keys).toHaveLength(NONE);
});
