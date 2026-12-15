// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins } from "../src/pins";
import { afterAll, describe, expect, test } from "bun:test";
import { file, write } from "bun";
import { installRelease, llvmRelease, runtimeFlags } from "../src/recipes/llvm-release";
import { lstat, mkdir, mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import { RefusalError } from "../src/lib";
import { contextOf } from "./recipe-support";
import { join } from "node:path/posix";
import { msvcRecord } from "../src/recipes/msvc";
import process from "node:process";
import { resourceDirOf } from "../src/recipes/llvm-runtimes";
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

test("the runtime is compiled without ThinLTO, and with -fPIC from CMake", () => {
  expect(runtimeFlags(["-O2", "-flto=thin", "-fPIE", "-fcf-protection=full"])).toEqual([
    "-O2",
    "-fcf-protection=full",
  ]);
});

const START = 0;
const BUILD_WORDS = 3;
const LAST = -1;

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
      "-DLLVM_ENABLE_RUNTIMES=compiler-rt;libcxx;libcxxabi;libunwind",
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

  test("deletes libc++'s experimental archive once installed", () => {
    const steps = llvmRelease(contextOf(LINUX, LLVM));
    expect(commandsOf(steps).at(LAST)).toEqual([
      "cmake",
      "-E",
      "rm",
      "/deps/toolchain/lib/x86_64-unknown-linux-gnu/libc++experimental.a",
    ]);
  });

  test("builds nothing on macOS, which uses the system's libc++", () => {
    const macos = variantById("macos-arm64-release-apple-m1");
    expect(llvmRelease(contextOf(macos, LLVM))).toEqual([]);
  });
});

test("builds compiler-rt's builtins alone, into clang's resource directory", () => {
  const ctx = contextOf(variantById("linux-x64-release-x86-64-v2"), LLVM);
  const [configure = []] = commandsOf(llvmRelease(ctx));
  for (const arg of [
    "-DCOMPILER_RT_BUILD_BUILTINS=ON",
    "-DCOMPILER_RT_BUILD_SANITIZERS=OFF",
    "-DCOMPILER_RT_BUILD_CRT=OFF",
    "-DCOMPILER_RT_INSTALL_PATH=/deps/toolchain/lib/clang/23",
    "-DCMAKE_C_COMPILER_TARGET=x86_64-unknown-linux-gnu",
  ]) {
    expect(configure).toContain(arg);
  }
});

test("clang's resource directory is named by the major version", () => {
  expect(resourceDirOf("23.1.5")).toBe("lib/clang/23");
  expect(() => resourceDirOf("main")).toThrow(RefusalError);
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

const RUNTIME_DIR = "lib/clang/23/lib/x86_64-unknown-linux-gnu";

/**
 * A release's `bin/` with the files and links of `FILES` and `LINKS`, a resource header, and two
 * shared sanitizer runtimes.
 */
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
    ...["libclang_rt.asan.so", "libclang_rt.scudo_standalone.so"].map(async (name) => {
      await write(join(release, RUNTIME_DIR, name), name);
    }),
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

  test("leaves out Scudo's shared allocator, and keeps the other runtimes", async () => {
    const runtimes = join(await installed(), RUNTIME_DIR);
    expect(await file(join(runtimes, "libclang_rt.asan.so")).exists()).toBe(true);
    expect(await file(join(runtimes, "libclang_rt.scudo_standalone.so")).exists()).toBe(false);
  });
});
