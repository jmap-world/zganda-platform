// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILDS_HERE, buildTest } from "./build-host";
import { afterAll, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path/posix";
import { fixtureOf, hostFixtureSet } from "./readobj-support";
import type { LayerBuild } from "../src/build-steps";
import type { LayerHook } from "../src/layers/index";
import { RefusalError } from "../src/lib";
import { file } from "bun";
import { finish } from "../src/build-finish";
import { hostToolchain } from "./host-toolchain";
import { readPins } from "../src/pins";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "build-finish-test-"));
const root = await realpath(made);
const set = hostFixtureSet();
const toolchain = await hostToolchain();
const PINS = await readPins("pins", { forBuild: true });
/** The toolchain layer's components: LLVM's release, which its build-time-only files come from. */
const LLVM = PINS.filter((component) => component.build === "llvm-release");
const GETTEXT = PINS.filter((component) => component.name === "gettext");
const TOOLCHAIN_LAYER = { components: LLVM, name: "toolchain" } as const;
const EPOCH = 0;
const JOBS = 1;

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

/**
 * A layer build in a fresh prefix whose last hook installs one fixture as `<dir>/<fixture>`, by
 * default `bin/<fixture>`, with the platform's suffix.
 */
const buildInstalling = async (fixture: string, path = `bin/${fixture}`): Promise<LayerBuild> => {
  const dir = await mkdtemp(join(root, "case-"));
  const prefix = join(dir, "prefix");
  const installed = `${path}${set.suffix}`;
  await mkdir(dirname(join(prefix, installed)), { recursive: true });
  const hook: LayerHook = {
    beforePack: async (ctx) => {
      await copyFile(fixtureOf(set, fixture), join(ctx.prefix, installed));
    },
  };
  return {
    built: set.variant,
    cache: join(dir, "cache"),
    epoch: EPOCH,
    hook,
    jobs: JOBS,
    layer: "base",
    prefix,
    repoRoot: dir,
    toolchain,
    work: join(dir, "work"),
  };
};

buildTest("a binary the last hook adds is checked like any other", async () => {
  const [check = ""] = set.checks;
  const build = await buildInstalling(`no-${check}`);
  const error = await rejection(finish(build, TOOLCHAIN_LAYER, new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`bin/no-${check}${set.suffix} (${check})`);
});

buildTest("a hardened binary the last hook adds is accepted", async () => {
  const build = await buildInstalling("hardened");
  await finish(build, TOOLCHAIN_LAYER, new Map());
  const installed = file(join(build.prefix, "bin", `hardened${set.suffix}`));
  expect(await installed.exists()).toBe(true);
});

/** A tool of the toolchain layer that the build-time-only list names on every platform. */
const LISTED_TOOL = "toolchain/bin/llvm-readobj";

buildTest("a build-time-only file of the toolchain layer is not checked", async () => {
  const [check = ""] = set.checks;
  const build = await buildInstalling(`no-${check}`, LISTED_TOOL);
  await finish(build, TOOLCHAIN_LAYER, new Map());
  expect(await file(join(build.prefix, `${LISTED_TOOL}${set.suffix}`)).exists()).toBe(true);
});

buildTest("the same path in another layer is checked", async () => {
  const [check = ""] = set.checks;
  const build = await buildInstalling(`no-${check}`, LISTED_TOOL);
  const error = await rejection(finish(build, { components: LLVM, name: "base" }, new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`${LISTED_TOOL}${set.suffix} (${check})`);
});

buildTest("a binary of the toolchain layer that the list does not name is checked", async () => {
  const [check = ""] = set.checks;
  const build = await buildInstalling(`no-${check}`, "toolchain/bin/unlisted");
  const error = await rejection(finish(build, TOOLCHAIN_LAYER, new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`toolchain/bin/unlisted${set.suffix} (${check})`);
});

// Only the gettext programs of a macOS build are listed, and none is installed here.
test.skipIf(!BUILDS_HERE || set.variant.platform !== "macos-arm64")(
  "a layer build that holds no binary an exception names is refused, naming the exception",
  async () => {
    const build = await buildInstalling("hardened");
    const error = await rejection(finish(build, { components: GETTEXT, name: "base" }, new Map()));
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain("compiled-path exceptions");
    expect(String(error)).toContain("bin/msgfmt");
  },
);

const SDK = "/Applications/Xcode_26.6.app/Contents/Developer/SDKs/MacOSX26.5.sdk";

test("a package file that names the SDK the variant's flags name is refused", async () => {
  const dir = await mkdtemp(join(root, "sdk-"));
  const prefix = join(dir, "prefix");
  const named = "lib/cmake/Foo/FooTargets.cmake";
  const build: LayerBuild = {
    built: set.variant,
    cache: join(dir, "cache"),
    epoch: EPOCH,
    flags: { cflags: [], cxxflags: [], env: { SDKROOT: SDK }, ldflags: [], rustflags: [] },
    hook: {},
    jobs: JOBS,
    layer: "base",
    prefix,
    repoRoot: dir,
    work: join(dir, "work"),
  };
  await mkdir(dirname(join(prefix, named)), { recursive: true });
  await file(join(prefix, named)).write(`${SDK}/System/Library/Frameworks/AppKit.framework\n`);
  const error = await rejection(finish(build, { components: [], name: "base" }, new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`${named} (${SDK})`);
});
