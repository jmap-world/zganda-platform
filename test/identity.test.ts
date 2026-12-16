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
  withDpkg,
  withFile,
  withMsvc,
  withTool,
} from "./identity-support";
import { BUILD_TOOLS, IDENTITY_SCHEME, identityOf } from "../src/identity";
import { afterAll, expect, test } from "bun:test";
import { sumOf } from "./pins-support";

afterAll(removeRepos);

const LINUX = "linux-x64-release-x86-64-v2";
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
    variant: LINUX,
    what: "a component's version",
  },
  {
    change: (world) => withAlpha(world, { sha256: sumOf("9") }),
    variant: LINUX,
    what: "a component's sha256",
  },
  {
    change: (world) => withAlpha(world, { build: "meson" }),
    variant: LINUX,
    what: "a component's build system",
  },
  {
    change: (world) => withAlpha(world, { name: "alpha-ng" }),
    variant: LINUX,
    what: "a component's name",
  },
  {
    change: (world) =>
      withComponent(world, "delta", {
        assets: {
          "linux-arm64": {
            sha256: sumOf("d"),
            url: "https://example.org/delta-{version}-a.tar.xz",
          },
          "linux-x64": { sha256: sumOf("f"), url: "https://example.org/delta-{version}-x.tar.xz" },
        },
      }),
    variant: LINUX,
    what: "the sha256 of a component's asset",
  },
  {
    change: (world) => withComponent(world, "delta", { omitted: ["the examples", "the tests"] }),
    variant: LINUX,
    what: "a component's omitted features",
  },
  {
    change: (world) =>
      withComponent(world, "delta", { platforms: ["linux-x64", "linux-arm64", "macos-arm64"] }),
    variant: LINUX,
    what: "a component's platforms",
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
    change: (world) => withMsvc(world, { windowsSdkVersion: "10.0.26200.0" }),
    variant: WINDOWS,
    what: "windowsSdkVersion",
  },
  {
    change: (world) => withBuildTools(world, { compiler: "19.52.37040" }),
    variant: WINDOWS,
    what: "the pinned compiler",
  },
  {
    change: (world) => withDpkg(world, "libc6-dev", "2.39-0ubuntu8.5"),
    variant: LINUX,
    what: "the installed version of an apt package the layer's jobs install",
  },
  {
    change: (world) => withDpkg(world, "libcrypt1", "1:4.4.36-4build2"),
    variant: LINUX,
    what: "the installed version of a package those apt packages depend on",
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
    identityIn(BASE_WORLD, LINUX),
    identityIn(withFile(BASE_WORLD, "src/smoke/new-check.ts", ""), LINUX),
  ]);
  expect(after).toBe(before);
});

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
    scheme: inputs.scheme,
  };
  expect(Object.keys(reordered.files)).not.toEqual(Object.keys(inputs.files));
  expect(Object.keys(reordered.environment)).not.toEqual(Object.keys(inputs.environment));
  expect(identityOf(reordered)).toBe(identityOf(inputs));
});

test("the identity scheme is part of every identity", async () => {
  const inputs = await inputsIn(BASE_WORLD, "base", LINUX);
  expect(inputs.scheme).toBe(IDENTITY_SCHEME);
  const next = merged(inputs, { scheme: IDENTITY_SCHEME + IDENTITY_SCHEME });
  expect(identityOf(next)).not.toBe(identityOf(inputs));
});
