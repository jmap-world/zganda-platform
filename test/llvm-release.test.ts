// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins } from "../src/pins";
import { CryptoHasher, file, write } from "bun";
import {
  KEYS_FILE,
  SIGNATURE_CHECKER,
  dearmor,
  releaseAssets,
  signedAssets,
} from "../src/llvm-signatures";
import { afterAll, describe, expect, test } from "bun:test";
import { installRelease, llvmRelease, runtimeFlags } from "../src/recipes/llvm-release";
import { lstat, mkdir, mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import { contextOf } from "./recipe-support";
import { join } from "node:path/posix";
import { msvcRecord } from "../src/recipes/msvc";
import process from "node:process";
import { tmpdir } from "node:os";
import { toolchainOf } from "../src/toolchain";
import { variantById } from "../src/platform";

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { force: true, recursive: true });
    }),
  );
});

const PINS = await readPins("pins", { forBuild: true });
const found = PINS.find((entry) => entry.name === "llvm");
if (!found) {
  throw new Error("pins/ has no llvm component");
}
const LLVM: Component = found;

/** The sha256 of `gpg --dearmor < pins/keys/llvm-release-keys.asc`. */
const DEARMORED_SHA256 = "8c00e9c6d0f747736e83b5ee4b86349c7167d3d6cba88d41a6560c93d7b0dd1b";

test("dearmor gives the binary keyring gpg gives", async () => {
  const keyring = dearmor(await file(KEYS_FILE).text());
  expect(new CryptoHasher("sha256").update(keyring).digest("hex")).toBe(DEARMORED_SHA256);
});

test("dearmor refuses text without a key block", () => {
  expect(() => dearmor("no keys here\n")).toThrow("no armoured public key block");
});

test("Linux unpacks its archive and the source, the others their archive", () => {
  expect(releaseAssets("linux-arm64")).toEqual(["linux-arm64", "source"]);
  expect(releaseAssets("macos-arm64")).toEqual(["macos-arm64"]);
  expect(releaseAssets("windows-x64")).toEqual(["windows-x64"]);
});

test("one Linux platform checks the OpenPGP signature of every file", () => {
  expect(SIGNATURE_CHECKER).toBe("linux-x64");
  expect(signedAssets("linux-x64")).toEqual([
    "source",
    "linux-arm64",
    "linux-x64",
    "macos-arm64",
    "windows-arm64",
    "windows-x64",
  ]);
  expect(signedAssets("linux-arm64")).toEqual([]);
  expect(signedAssets("windows-arm64")).toEqual([]);
});

test("the runtime is compiled without ThinLTO, and with -fPIC from CMake", () => {
  expect(runtimeFlags(["-O2", "-flto=thin", "-fPIE", "-fcf-protection=full"])).toEqual([
    "-O2",
    "-fcf-protection=full",
  ]);
});

const START = 0;
const BUILD_WORDS = 3;

/** The command of each step of a recipe, in order. */
const commandsOf = (steps: readonly Readonly<{ cmd: readonly string[] }>[]): string[][] =>
  steps.map((step) => [...step.cmd]);

describe("the llvm-release recipe", () => {
  const LINUX = variantById("linux-x64-release-x86-64-v2");

  test("builds the C++ runtime from the source on Linux", () => {
    const ctx = contextOf(LINUX, LLVM);
    const [configure = [], build = [], install = []] = commandsOf(llvmRelease(ctx));
    for (const arg of [
      "-S",
      "/work/alpha/project/llvm-project-23.1.5.src/runtimes",
      "-DLLVM_ENABLE_RUNTIMES=libcxx;libcxxabi;libunwind",
      "-DLIBCXX_HARDENING_MODE=fast",
      "-DLIBCXX_ENABLE_SHARED=OFF",
      "-DCMAKE_CXX_COMPILER_WORKS=ON",
      "-DCMAKE_CXX_FLAGS_RELEASE=",
      "-DCMAKE_INSTALL_PREFIX=/deps/toolchain",
      "-DLLVM_DEFAULT_TARGET_TRIPLE=x86_64-unknown-linux-gnu",
    ]) {
      expect(configure).toContain(arg);
    }
    const asm = configure.find((arg) => arg.startsWith("-DCMAKE_ASM_FLAGS=")) ?? "";
    for (const flag of [
      "-fcf-protection=full",
      "-fstack-protector-strong",
      "-D_FORTIFY_SOURCE=3",
    ]) {
      expect(asm).toContain(flag);
    }
    expect(asm).not.toContain("-flto");
    expect(build.slice(START, BUILD_WORDS)).toEqual(["cmake", "--build", ctx.build]);
    expect(install).toEqual(["cmake", "--install", ctx.build]);
  });

  test("builds nothing on macOS, which uses the system's libc++", () => {
    const macos = variantById("macos-arm64-release-apple-m1");
    expect(llvmRelease(contextOf(macos, LLVM))).toEqual([]);
  });
});

test("toolchainOf names the programs in the prefix's toolchain directory", () => {
  const toolchain = toolchainOf("/zp/prefix", "linux-arm64");
  expect(toolchain.root).toBe("/zp/prefix/toolchain");
  expect(toolchain.cc).toBe("/zp/prefix/toolchain/bin/clang");
  expect(toolchain.readobj).toBe("/zp/prefix/toolchain/bin/llvm-readobj");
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

/** The links of a Linux release's `bin/`, each to the file or link it names. */
const LINKS: Readonly<Record<string, string>> = {
  clang: "clang-23",
  "clang++": "clang",
  "ld.lld": "lld",
  "llvm-ranlib": "llvm-ar",
  "llvm-strip": "llvm-objcopy",
};
const FILES = ["clang-23", "lld", "llvm-ar", "llvm-nm", "llvm-readobj", "llvm-objcopy"];

/** A release's `bin/` with the files and links of `FILES` and `LINKS`, and a resource header. */
const fakeRelease = async (release: string): Promise<void> => {
  await mkdir(join(release, "bin"), { recursive: true });
  await Promise.all([
    ...[...FILES, "llvm-symbolizer", "clang-cpp"].map(async (name) => {
      await write(join(release, "bin", name), name);
    }),
    ...Object.entries(LINKS).map(async (entry: readonly [string, string]) => {
      const [name, target] = entry;
      await symlink(target, join(release, "bin", name));
    }),
    write(join(release, "lib", "clang", "23", "include", "stddef.h"), "header"),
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
  await installRelease(join(root, "release"), join(root, "layer"), "linux-x64");
  return join(root, "layer");
};

describe.skipIf(process.platform === "win32")("installRelease", () => {
  test("copies a link to a program it copies as a link, and any other as a file", async () => {
    const bin = join(await installed(), "bin");
    expect(await file(join(bin, "clang")).text()).toBe("clang-23");
    expect(await isLink(join(bin, "clang"))).toBe(false);
    expect(await readlink(join(bin, "clang++"))).toBe("clang");
    expect(await readlink(join(bin, "llvm-ranlib"))).toBe("llvm-ar");
    expect(await file(join(bin, "ld.lld")).text()).toBe("lld");
  });

  test("copies only the listed programs, and the resource directory", async () => {
    const layer = await installed();
    expect(await file(join(layer, "bin", "clang-23")).exists()).toBe(false);
    expect(await file(join(layer, "bin", "clang-cpp")).exists()).toBe(false);
    const header = join(layer, "lib", "clang", "23", "include", "stddef.h");
    expect(await file(header).text()).toBe("header");
  });
});
