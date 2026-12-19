// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Asset, sourceOf } from "./pins";
import { RefusalError, run, sha256File } from "./lib";
import { ZIP_ARCHIVE, unpackZip } from "./unpack-zip";
import { basename, join } from "node:path/posix";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import type { PlatformId } from "./platform";
import type { Sourced } from "./sources";
import { URL } from "node:url";
import { download } from "./download";
import process from "node:process";

const TAR_ARCHIVES = [".tar.xz", ".tar.gz", ".tgz", ".tar.bz2", ".tar.zst"] as const;
const ONE = 1;
export const NO_SUM = "";

// LLVM's `.tar.zst` archives use a window of 2^30 bytes, which a plain `zstd -d` refuses.
const ZSTD_DECOMPRESS = "zstd -d --long=31";

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** The SHA-256 of a file, or an empty string when there is no such file. */
export const sumIfPresent = async (path: string): Promise<string> => {
  try {
    const sum = await sha256File(path);
    return sum;
  } catch (error) {
    if (isMissing(error)) {
      return NO_SUM;
    }
    throw error;
  }
};

/** Downloads to `part`, checks the hash, and moves the file to `final`, or removes it. */
const downloadVerified = async (
  { sha256, url }: Readonly<Asset>,
  part: string,
  final: string,
): Promise<void> => {
  await download(url, part);
  const actual = await sha256File(part);
  if (actual !== sha256) {
    await rm(part, { force: true });
    throw new RefusalError(
      `${url} has sha256 ${actual}, but the pin is ${sha256}; check the url, then re-pin`,
    );
  }
  await rename(part, final);
};

/**
 * Downloads a source into the cache and returns the path of the verified archive. A cached file
 * is used only if its hash still matches the pin; the download goes to a `.part` file, which is
 * renamed once verified, so that the cache never holds a half-written or unchecked archive.
 */
export const fetchSource = async (
  source: Readonly<Sourced>,
  key: PlatformId | "source",
  cacheDir: string,
): Promise<string> => {
  const asset = sourceOf(source, key);
  const { sha256, url } = asset;
  if (sha256 === NO_SUM) {
    throw new RefusalError(
      `\`${source.name}\` has no pinned sha256 for \`${key}\`; run \`bun src/pin-sums.ts pins\` to fill it`,
    );
  }
  const stem = `${source.name}-${source.version}-${key}`;
  const final = join(cacheDir, `${stem}-${basename(new URL(url).pathname)}`);
  if ((await sumIfPresent(final)) !== sha256) {
    await mkdir(cacheDir, { recursive: true });
    await downloadVerified(asset, join(cacheDir, `${stem}.part`), final);
  }
  return final;
};

/**
 * The `tar` that unpacks: on Windows, the system's own bsdtar. Git for Windows puts GNU tar first
 * on PATH in its shell, and GNU tar reads `D:/...` as a file on a remote host named `D`.
 */
const tarProgram = (): string => {
  if (process.platform !== "win32") {
    return "tar";
  }
  const root = (process.env["SystemRoot"] ?? "C:/Windows").replaceAll("\\", "/");
  return `${root}/System32/tar.exe`;
};

/** The `tar` options that decompress an archive, by its suffix. */
const compressionOf = (archive: string): string[] => {
  if (archive.endsWith(".tar.zst")) {
    return ["--use-compress-program", ZSTD_DECOMPRESS];
  }
  return [];
};

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isDirectory();
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
};

/** The one directory in `dest`, or a refusal naming what is there instead. */
const onlyDirectory = async (archive: string, dest: string): Promise<string> => {
  const entries = await readdir(dest);
  const [top = NO_SUM] = entries;
  if (entries.length !== ONE || !(await isDirectory(join(dest, top)))) {
    throw new RefusalError(
      `${archive} must hold one top-level directory; it holds ${entries.join(", ")}`,
    );
  }
  return join(dest, top);
};

/** Refuses an archive whose kind is not known. */
const refuseUnknown = (archive: string): void => {
  const known = [...TAR_ARCHIVES, ZIP_ARCHIVE];
  if (!known.some((suffix) => archive.endsWith(suffix))) {
    throw new RefusalError(`cannot unpack ${archive}: only ${known.join(", ")} are known`);
  }
};

/**
 * Unpacks an archive into `dest` and returns the one directory it holds. A tar archive is
 * unpacked with the environment's `tar`, and one that does not hold exactly one top-level
 * directory is refused: later steps build from that directory and cannot guess which entry is the
 * source. A zip archive goes into a directory of its own (see `unpackZip`).
 */
export const unpackSource = async (archive: string, dest: string): Promise<string> => {
  refuseUnknown(archive);
  await rm(dest, { force: true, recursive: true });
  await mkdir(dest, { recursive: true });
  if (archive.endsWith(ZIP_ARCHIVE)) {
    return unpackZip(archive, dest);
  }
  await run([tarProgram(), "-C", dest, ...compressionOf(archive), "-xf", archive]);
  const top = await onlyDirectory(archive, dest);
  return top;
};

/**
 * Unpacks one file of an archive into `dest` and returns its path. `member` is the file's path
 * inside the archive, top-level directory included.
 */
export const unpackMember = async (
  archive: string,
  member: string,
  dest: string,
): Promise<string> => {
  await mkdir(dest, { recursive: true });
  await run([tarProgram(), "-C", dest, ...compressionOf(archive), "-xf", archive, member]);
  return join(dest, member);
};
