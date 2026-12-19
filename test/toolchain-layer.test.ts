// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { TOOLCHAIN_HOOK, systemRecord, toolchainRecord } from "../src/layers/toolchain";
import { afterAll, describe, expect, test } from "bun:test";
import { cachedRelease, freshDir, removeAll, withStubs } from "./release-stubs";
import { readEnvironment, readPins } from "../src/pins";
import { RefusalError } from "../src/lib";
import { buildComponent } from "../src/build-steps";
import { join } from "node:path/posix";
import process from "node:process";
import { readdir } from "node:fs/promises";
import { variantById } from "../src/platform";

const dirs: string[] = [];
afterAll(async () => {
  await removeAll(dirs);
});

const PINS = await readPins("pins", { forBuild: true });
const found = PINS.find((entry) => entry.build === "llvm-release");
if (!found) {
  throw new Error("pins/ has no llvm-release component");
}
const LLVM = found;
const ENV = await readEnvironment();
const FAIL = 1;
const PASS = 0;
const EPOCH = 0;
const JOBS = 1;

/** The names in a directory, or none when it does not exist. */
const namesIn = async (dir: string): Promise<string[]> => {
  const names = await readdir(dir).catch((): string[] => []);
  return names;
};

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

describe.skipIf(process.platform === "win32")("the toolchain layer's check of the release", () => {
  test("a bad Sigstore bundle stops the build before anything is unpacked", async () => {
    const root = await freshDir("toolchain-layer-");
    dirs.push(root);
    const cache = join(root, "cache");
    const release = await cachedRelease(LLVM, cache);
    const build = {
      built: variantById("macos-arm64-release-apple-m1"),
      cache,
      epoch: EPOCH,
      hook: TOOLCHAIN_HOOK,
      jobs: JOBS,
      layer: "toolchain" as const,
      prefix: join(root, "prefix"),
      repoRoot: ".",
      work: join(root, "work"),
    };
    await withStubs({ gh: FAIL, gpgv: PASS }, async () => {
      const error = await rejection(buildComponent(build, release));
      expect(error).toBeInstanceOf(RefusalError);
      expect(String(error)).toContain("Sigstore bundle");
    });
    expect(await namesIn(build.work)).toEqual([]);
    expect(await namesIn(build.prefix)).toEqual([]);
  });
});

test("the check of the release refuses a build without a variant", async () => {
  const { beforePrepare } = TOOLCHAIN_HOOK;
  if (!beforePrepare) {
    throw new Error("the toolchain hook checks nothing before prepare");
  }
  const error = await rejection(beforePrepare(LLVM, { cache: "unused" }));
  expect(error).toBeInstanceOf(RefusalError);
});

describe("toolchain.json", () => {
  const LINUX = variantById("linux-x64-release-x86-64-v2");

  test("records LLVM, the variant, its flags with placeholders, and the system", () => {
    const record = toolchainRecord(
      { epoch: EPOCH, llvm: "23.1.5", variant: LINUX },
      { container: "image@sha256:0", triple: "x86_64-unknown-linux-gnu" },
    );
    expect(record).toMatchObject({
      container: "image@sha256:0",
      llvm: "23.1.5",
      triple: "x86_64-unknown-linux-gnu",
      variant: LINUX.id,
    });
    expect(Object.keys(record).toSorted()).toEqual([
      "container",
      "flags",
      "llvm",
      "placeholders",
      "triple",
      "variant",
    ]);
    const text = JSON.stringify(record);
    expect(text).toContain("-fcf-protection=full");
    expect(text).toContain("-ffile-prefix-map={build}=.");
    expect(text).toContain("-ffile-prefix-map={prefix}=zganda-platform");
    expect(Object.keys(record["placeholders"] ?? {}).toSorted()).toEqual([
      "{build}",
      "{prefix}",
      "{sdk}",
    ]);
  });

  test("records the container and triple on Linux, and Xcode on macOS", async () => {
    expect(await systemRecord(".", "linux-arm64")).toEqual({
      container: ENV.linuxContainer,
      triple: "aarch64-unknown-linux-gnu",
    });
    expect(await systemRecord(".", "macos-arm64")).toEqual({ xcode: ENV.xcode });
  });
});
