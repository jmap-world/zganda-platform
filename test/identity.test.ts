// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BASE_WORLD,
  type World,
  inputsIn,
  merged,
  removeRepos,
  withAlpha,
  withBuildTool,
  withBuildTools,
  withComponent,
  withFile,
  withMsvc,
  withTool,
} from "./identity-support";
import { BUILD_TOOLS, IDENTITY_SCHEME, identityOf } from "../src/identity";
import { afterAll, expect, test } from "bun:test";
import { sumOf } from "./pins-support";

afterAll(removeRepos);

const RELEASE = "windows-x64-release-x86-64-v2";
const MACOS = "macos-arm64-debug";
const WINDOWS = "windows-x64-debug";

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
    variant: RELEASE,
    what: "a component's version",
  },
  {
    change: (world) => withAlpha(world, { sha256: sumOf("9") }),
    variant: RELEASE,
    what: "a component's sha256",
  },
  {
    change: (world) => withAlpha(world, { build: "meson" }),
    variant: RELEASE,
    what: "a component's build system",
  },
  {
    change: (world) => withAlpha(world, { name: "alpha-ng" }),
    variant: RELEASE,
    what: "a component's name",
  },
  {
    change: (world) =>
      withComponent(world, "delta", {
        assets: {
          "windows-arm64": { sha256: sumOf("d"), url: "https://example.org/delta-{version}-a.zip" },
          "windows-x64": { sha256: sumOf("f"), url: "https://example.org/delta-{version}-x.zip" },
        },
      }),
    variant: RELEASE,
    what: "the sha256 of a component's asset",
  },
  {
    change: (world) => withComponent(world, "delta", { omitted: ["the examples", "the tests"] }),
    variant: RELEASE,
    what: "a component's omitted features",
  },
  {
    change: (world) =>
      withComponent(world, "delta", { platforms: ["windows-x64", "windows-arm64", "macos-arm64"] }),
    variant: RELEASE,
    what: "a component's platforms",
  },
  {
    change: (world) => withAlpha(world, { options: ["-DCOMMON=OFF"] }),
    variant: RELEASE,
    what: "one option",
  },
  {
    change: (world) => withAlpha(world, { optionsBy: { windows: ["-DOS=other"] } }),
    variant: RELEASE,
    what: "one option of the operating system",
  },
  {
    change: (world) =>
      withAlpha(world, { patches: [{ file: "patches/alpha/fix.patch", sha256: sumOf("a") }] }),
    variant: RELEASE,
    what: "a patch's sha256",
  },
  {
    change: (world) => withFile(world, "patches/alpha/fix.patch", "--- a/x\n+++ b/y\n"),
    variant: RELEASE,
    what: "a patch file's content",
  },
  {
    change: (world) => withFile(world, "src/flags.ts", "export const level = 2;\n"),
    variant: RELEASE,
    what: "one byte of a BUILD_CODE file",
  },
  {
    change: (world) => withFile(world, "src/recipes/new.ts", ""),
    variant: RELEASE,
    what: "a new BUILD_CODE file",
  },
  {
    change: (world) => merged(world, { belowSeed: "second" }),
    variant: RELEASE,
    what: "an identity below",
  },
  {
    change: (world) => merged(world, { env: merged(world.env, { xcode: "26.7" }) }),
    variant: MACOS,
    what: "the Xcode version",
  },
  {
    change: (world) =>
      merged(world, { env: merged(world.env, { sourceDateEpoch: 1_767_225_601 }) }),
    variant: RELEASE,
    what: "source_date_epoch",
  },
  ...BUILD_TOOLS.map((name): Change => ({
    change: (world) => withBuildTool(world, name),
    variant: RELEASE,
    what: `the version of build tool ${name}`,
  })),
  {
    change: (world) => withTool(world, "generator", { version: "2.2" }),
    variant: RELEASE,
    what: "the version of a [[tool]] the layer's jobs install",
  },
  {
    change: (world) =>
      withTool(world, "generator", {
        assets: {
          "windows-x64": { sha256: sumOf("c"), url: "https://example.org/gen-{version}.zip" },
        },
      }),
    variant: RELEASE,
    what: "the sha256 of a [[tool]] the layer's jobs install",
  },
  {
    change: (world) => withTool(world, "pkgconf", { version: "3.0.12" }),
    variant: MACOS,
    what: "the version of a [[tool]] of the layer's platform",
  },

  {
    change: (world) => withMsvc(world, { windowsSdkVersion: "10.0.26200.0" }),
    variant: WINDOWS,
    what: "windowsSdkVersion",
  },
  {
    change: (world) => withBuildTools(world, { compiler: "19.52.37040" }),
    variant: WINDOWS,
    what: "the pinned compiler",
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

test("a new file of the smoke test keeps every identity", async () => {
  const [before, after] = await Promise.all([
    identityIn(BASE_WORLD, RELEASE),
    identityIn(withFile(BASE_WORLD, "src/smoke/new-check.ts", ""), RELEASE),
  ]);
  expect(after).toBe(before);
});

test("changing the key alone gives a new identity", async () => {
  const inputs = await inputsIn(BASE_WORLD, "base", RELEASE);
  const rekeyed = merged(inputs, { key: "windows-x64-release-x86-64-v3" });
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
    scheme: inputs.scheme,
  };
  expect(Object.keys(reordered.files)).not.toEqual(Object.keys(inputs.files));
  expect(Object.keys(reordered.environment)).not.toEqual(Object.keys(inputs.environment));
  expect(identityOf(reordered)).toBe(identityOf(inputs));
});

test("the identity scheme is part of every identity", async () => {
  const inputs = await inputsIn(BASE_WORLD, "base", RELEASE);
  expect(inputs.scheme).toBe(IDENTITY_SCHEME);
  const next = merged(inputs, { scheme: IDENTITY_SCHEME + IDENTITY_SCHEME });
  expect(identityOf(next)).not.toBe(identityOf(inputs));
});
