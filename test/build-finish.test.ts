// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { fixtureOf, hostFixtureSet } from "./readobj-support";
import type { LayerBuild } from "../src/build-steps";
import type { LayerHook } from "../src/layers/index";
import { RefusalError } from "../src/lib";
import { file } from "bun";
import { finish } from "../src/build-finish";
import { hostToolchain } from "./host-toolchain";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "build-finish-test-"));
const root = await realpath(made);
const set = hostFixtureSet();
const toolchain = await hostToolchain();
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

/** A layer build in a fresh prefix whose last hook installs one fixture as `bin/<fixture>`. */
const buildInstalling = async (fixture: string): Promise<LayerBuild> => {
  const dir = await mkdtemp(join(root, "case-"));
  const prefix = join(dir, "prefix");
  await mkdir(join(prefix, "bin"), { recursive: true });
  const name = `${fixture}${set.suffix}`;
  const hook: LayerHook = {
    beforePack: async (ctx) => {
      await copyFile(fixtureOf(set, fixture), join(ctx.prefix, "bin", name));
    },
  };
  return {
    built: set.variant,
    cache: join(dir, "cache"),
    epoch: EPOCH,
    hook,
    jobs: JOBS,
    prefix,
    repoRoot: dir,
    toolchain,
    work: join(dir, "work"),
  };
};

test("a binary the last hook adds is checked like any other", async () => {
  const [check = ""] = set.checks;
  const build = await buildInstalling(`no-${check}`);
  const error = await rejection(finish(build, "toolchain", new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`bin/no-${check}${set.suffix} (${check})`);
});

test("a hardened binary the last hook adds is accepted", async () => {
  const build = await buildInstalling("hardened");
  await finish(build, "toolchain", new Map());
  const installed = file(join(build.prefix, "bin", `hardened${set.suffix}`));
  expect(await installed.exists()).toBe(true);
});
