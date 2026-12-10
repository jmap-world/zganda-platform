// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins, sourceOf } from "./pins";
import { PLATFORMS, type PlatformId, hostPlatform } from "./platform";
import { RefusalError, messageOf } from "./lib";
import { basename, join } from "node:path/posix";
import { fetchSource, unpackMember } from "./fetch";
import { rename, rm, stat } from "node:fs/promises";
import { URL } from "node:url";
import process from "node:process";

/**
 * Installs the `llvm-readobj` of the pinned LLVM release, which the binary checks read every
 * format with, from the release archive of this machine's platform. Only that one program is
 * unpacked: the archive holds over 7 GB of tools. `sha256` prints the archive's checksum, which a
 * workflow keys its cache of the program on.
 */

const USAGE = "usage: bun src/llvm-readobj.ts sha256 | install [<directory>]";
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const ONE = 1;
const NONE = 0;
const START = 0;
const ARCHIVE_SUFFIX = ".tar.zst";
const DEFAULT_DIR = "build/llvm-readobj";
const CACHE = "build/sources";

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/** The file name of `llvm-readobj` on a platform. */
export const readobjName = (platform: PlatformId): string => {
  if (PLATFORMS[platform].os === "windows") {
    return "llvm-readobj.exe";
  }
  return "llvm-readobj";
};

/** The pinned LLVM release. */
const llvmOf = async (pinsDir: string): Promise<Component> => {
  const pins = await readPins(pinsDir, { forBuild: true });
  const found = pins.find((entry) => entry.name === "llvm");
  if (!found) {
    throw new RefusalError(`${pinsDir} pins no \`llvm\` component`);
  }
  return found;
};

/**
 * The archive's one top-level directory: every LLVM release archive is named after the directory
 * it holds.
 */
const topDirectory = (llvm: Component, platform: PlatformId): string => {
  const name = basename(new URL(sourceOf(llvm, platform).url).pathname);
  if (!name.endsWith(ARCHIVE_SUFFIX)) {
    throw new RefusalError(
      `the LLVM archive of ${platform} is not a \`${ARCHIVE_SUFFIX}\`: ${name}`,
    );
  }
  return name.slice(START, -ARCHIVE_SUFFIX.length);
};

/** The checksum of the pinned LLVM archive of a platform. */
export const llvmSha256 = async (platform: PlatformId, pinsDir = "pins"): Promise<string> => {
  const llvm = await llvmOf(pinsDir);
  return sourceOf(llvm, platform).sha256;
};

/** Unpacks `llvm-readobj` from the pinned release archive of a platform into `dir`. */
const unpackReadobj = async (
  dir: string,
  platform: PlatformId,
  paths: Readonly<{ cache: string; pinsDir: string }>,
): Promise<string> => {
  const name = readobjName(platform);
  const llvm = await llvmOf(paths.pinsDir);
  const archive = await fetchSource(llvm, platform, paths.cache);
  const scratch = join(dir, "unpack");
  await rm(scratch, { force: true, recursive: true });
  const member = `${topDirectory(llvm, platform)}/bin/${name}`;
  const unpacked = await unpackMember(archive, member, scratch);
  await rename(unpacked, join(dir, name));
  await rm(scratch, { force: true, recursive: true });
  return join(dir, name);
};

/**
 * The path of `llvm-readobj` in `dir`, installed there from the pinned release first if it is
 * not there yet. The release archive is downloaded into `paths.cache`.
 */
export const installReadobj = async (
  dir: string,
  platform: PlatformId,
  paths: Readonly<{ cache: string; pinsDir: string }>,
): Promise<string> => {
  const installed = join(dir, readobjName(platform));
  if (await exists(installed)) {
    return installed;
  }
  const unpacked = await unpackReadobj(dir, platform, paths);
  return unpacked;
};

const main = async (args: readonly string[]): Promise<string> => {
  const [command, dir = DEFAULT_DIR, ...rest] = args;
  const platform = hostPlatform();
  if (command === "sha256" && args.length === ONE) {
    const sum = await llvmSha256(platform);
    return sum;
  }
  if (command === "install" && rest.length === NONE) {
    const installed = await installReadobj(dir, platform, { cache: CACHE, pinsDir: "pins" });
    return installed;
  }
  throw new RefusalError(USAGE);
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await main(process.argv.slice(FIRST_ARGUMENT))}\n`);
  } catch (error) {
    process.stderr.write(`llvm-readobj: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
