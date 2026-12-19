// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, describe, expect, test } from "bun:test";
import { file, write } from "bun";
import { installRelease, llvmRelease } from "../src/recipes/llvm-release";
import { lstat, mkdir, mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import { join } from "node:path/posix";
import { msvcRecord } from "../src/recipes/msvc";
import process from "node:process";
import { tmpdir } from "node:os";
import { toolchainOf } from "../src/toolchain";

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { force: true, recursive: true });
    }),
  );
});

test("the recipe has no step: the toolchain layer's hooks install the release", () => {
  expect(llvmRelease()).toEqual([]);
});

test("toolchainOf names the programs in the prefix's toolchain directory", () => {
  const toolchain = toolchainOf("/opt/zp/prefix", "macos-arm64");
  expect(toolchain.root).toBe("/opt/zp/prefix/toolchain");
  expect(toolchain.cc).toBe("/opt/zp/prefix/toolchain/bin/clang");
  expect(toolchain.readobj).toBe("/opt/zp/prefix/toolchain/bin/llvm-readobj");
});

test("msvcRecord names the versions and how to enter them", () => {
  const probe = {
    msvcFullVersion: "195237029",
    vcToolsVersion: "14.52.37029",
    windowsSdkVersion: "10.0.26100.0",
  };
  expect(msvcRecord(probe, "windows-arm64")).toEqual({
    enter: { command: "vcvarsall.bat arm64", required: ["VCToolsVersion", "WindowsSDKVersion"] },
    msvc_full_version: "195237029",
    msvc_toolset: "14.52.37029",
    windows_sdk: "10.0.26100.0",
  });
});

/** The links of a macOS release's `bin/`, each to the file or link it names. */
const LINKS: Readonly<Record<string, string>> = {
  clang: "clang-23",
  "clang++": "clang",
  "llvm-ranlib": "llvm-ar",
  "llvm-strip": "llvm-objcopy",
};
const FILES = [
  "clang-23",
  "lld",
  "llvm-ar",
  "llvm-nm",
  "llvm-readobj",
  "llvm-objcopy",
  "llvm-symbolizer",
];

/** A release's `bin/` with the files and links of `FILES` and `LINKS`, a header and libLTO. */
const fakeRelease = async (release: string): Promise<void> => {
  await mkdir(join(release, "bin"), { recursive: true });
  await Promise.all([
    ...[...FILES, "clang-cpp"].map(async (name) => {
      await write(join(release, "bin", name), name);
    }),
    ...Object.entries(LINKS).map(async (entry: readonly [string, string]) => {
      const [name, target] = entry;
      await symlink(target, join(release, "bin", name));
    }),
    write(join(release, "lib", "clang", "23", "include", "stddef.h"), "header"),
    write(join(release, "lib", "libLTO.dylib"), "libLTO"),
  ]);
};

const isLink = async (path: string): Promise<boolean> => {
  const entry = await lstat(path);
  return entry.isSymbolicLink();
};

/** Installs a fake release into a fresh directory and returns the layer's directory. */
const installed = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "llvm-release-"));
  dirs.push(root);
  await fakeRelease(join(root, "release"));
  await installRelease(join(root, "release"), join(root, "layer"), "macos-arm64");
  return join(root, "layer");
};

describe.skipIf(process.platform === "win32")("installRelease", () => {
  test("copies a link to a program it copies as a link, and any other as a file", async () => {
    const bin = join(await installed(), "bin");
    expect(await file(join(bin, "clang")).text()).toBe("clang-23");
    expect(await isLink(join(bin, "clang"))).toBe(false);
    expect(await readlink(join(bin, "clang++"))).toBe("clang");
    expect(await readlink(join(bin, "llvm-ranlib"))).toBe("llvm-ar");
    expect(await file(join(bin, "lld")).text()).toBe("lld");
  });

  test("copies only the listed programs, and the resource directory", async () => {
    const layer = await installed();
    expect(await file(join(layer, "bin", "clang-23")).exists()).toBe(false);
    expect(await file(join(layer, "bin", "clang-cpp")).exists()).toBe(false);
    const header = join(layer, "lib", "clang", "23", "include", "stddef.h");
    expect(await file(header).text()).toBe("header");
  });

  test("copies libLTO, which ld64 loads to read the release's bitcode", async () => {
    const layer = await installed();
    expect(await file(join(layer, "lib", "libLTO.dylib")).text()).toBe("libLTO");
  });
});
