// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, type PlatformId } from "../platform";
import { RefusalError, run } from "../lib";
import { cp, lstat, mkdir, readlink, rm, symlink } from "node:fs/promises";
import type { Step } from "./common";
import { isUniversalFile } from "../checks/binary-format";
import { join } from "node:path/posix";
import { walkTree } from "../tree";

/**
 * LLVM's official release build, installed as the toolchain layer: a few of its programs, clang's
 * resource directory and, on macOS, libLTO. The recipe has no step of its own; the toolchain
 * layer's hooks check the release's signatures and copy its files.
 */

/** The programs the builds and the checks run, out of the release's `bin/`, by system. */
export const TOOLS: Readonly<Record<Os, readonly string[]>> = {
  macos: [
    "clang",
    "clang++",
    "lld",
    "llvm-ar",
    "llvm-ranlib",
    "llvm-nm",
    "llvm-readobj",
    "llvm-objcopy",
    "llvm-strip",
    "llvm-symbolizer",
  ],
  windows: ["llvm-readobj.exe", "llvm-nm.exe"],
};

const MAX_LINKS = 8;
const LAST = -1;
const ARM64 = "arm64";
const WORDS = /\s+/u;

/** What a symbolic link names, or "" for any other entry. */
const linkTarget = async (path: string): Promise<string> => {
  const entry = await lstat(path);
  if (!entry.isSymbolicLink()) {
    return "";
  }
  const target = await readlink(path);
  return target;
};

/** Where the programs of `bin/` are copied from and to, and which are copied. */
interface ToolCopy {
  readonly from: string;
  readonly to: string;
  readonly copied: readonly string[];
}

/**
 * Copies the program first in `chain` into the layer. A symbolic link whose chain reaches
 * another program that is copied stays a link to it, as `clang++` to `clang`; any other entry is
 * copied as the file its chain ends at, as `clang`, which is a link to `clang-<major>`.
 */
const copyTool = async (copy: Readonly<ToolCopy>, chain: readonly string[]): Promise<void> => {
  const [name = ""] = chain;
  if (chain.length > MAX_LINKS) {
    throw new RefusalError(
      `${join(copy.from, name)} is a chain of more than ${String(MAX_LINKS)} links`,
    );
  }
  const at = join(copy.from, chain.at(LAST) ?? name);
  const target = await linkTarget(at);
  if (target === "" || target.includes("/")) {
    await cp(at, join(copy.to, name), { dereference: true });
  } else if (target !== name && copy.copied.includes(target)) {
    await symlink(target, join(copy.to, name));
  } else {
    await copyTool(copy, [...chain, target]);
  }
};

/** Copies the system's programs out of the release's `bin/` into the layer's. */
const installTools = async (release: string, root: string, os: Os): Promise<void> => {
  const to = join(root, "bin");
  await mkdir(to, { recursive: true });
  const tools = TOOLS[os];
  const copy = { copied: tools, from: join(release, "bin"), to };
  await Promise.all(
    tools.map(async (name) => {
      await copyTool(copy, [name]);
    }),
  );
};

/**
 * Reduces every universal Mach-O file under `dir` to its arm64 part, with the release's own
 * `llvm-lipo`, and deletes one that has none. The macOS release ships some of clang's runtimes
 * for several architectures; the layer is for arm64 alone, and the hardening checks read one
 * architecture per file.
 */
const thinUniversal = async (lipo: string, dir: string): Promise<void> => {
  const entries = await walkTree(dir);
  await Promise.all(
    entries
      .filter((entry) => entry.kind === "file")
      .map(async ({ path }) => {
        const at = join(dir, path);
        if (!(await isUniversalFile(at))) {
          return;
        }
        const archs = await run([lipo, "-archs", at]);
        if (!archs.split(WORDS).includes(ARM64)) {
          await rm(at);
          return;
        }
        await run([lipo, at, "-thin", ARM64, "-output", at]);
      }),
  );
};

/**
 * Copies the release's files the layer holds from the unpacked archive `release` into `root`: the
 * system's programs, and on macOS clang's resource directory with its sanitizer runtimes and
 * `lib/libLTO.dylib`, which ld64 loads to read the bitcode of this LLVM.
 */
export const installRelease = async (
  release: string,
  root: string,
  platform: PlatformId,
): Promise<void> => {
  const { os } = PLATFORMS[platform];
  await installTools(release, root, os);
  if (os === "windows") {
    return;
  }
  await cp(join(release, "lib", "clang"), join(root, "lib", "clang"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  await cp(join(release, "lib", "libLTO.dylib"), join(root, "lib", "libLTO.dylib"), {
    dereference: true,
  });
  await thinUniversal(join(release, "bin", "llvm-lipo"), join(root, "lib", "clang"));
};

/** The recipe of LLVM's release, which has no step: the toolchain layer's hooks install it. */
export const llvmRelease = (): Step[] => [];
