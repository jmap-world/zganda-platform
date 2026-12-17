// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Asset, type Component, type Patch, sourceOf } from "./pins";
import { RefusalError, messageOf, run, sha256File } from "./lib";
import { type RetryOptions, retrying, retryingOnly } from "./retry";
import { ZIP_ARCHIVE, unpackZip } from "./unpack-zip";
import { basename, dirname, join } from "node:path/posix";
import { fetch, write } from "bun";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import type { PlatformId } from "./platform";
import type { Sourced } from "./sources";
import { URL } from "node:url";
import nodePath from "node:path";
import process from "node:process";

const TAR_ARCHIVES = [".tar.xz", ".tar.gz", ".tgz", ".tar.bz2", ".tar.zst"] as const;
const ONE = 1;
const NO_SUM = "";
/**
 * Git reads "/dev/null" as the empty file on every platform: Git for Windows maps the name to its
 * null device itself, and fails on Windows' own name for it, `\\.\nul`.
 */
const GIT_NULL_DEVICE = "/dev/null";

// LLVM's `.tar.zst` archives use a window of 2^30 bytes, which a plain `zstd -d` refuses.
const ZSTD_DECOMPRESS = "zstd -d --long=31";

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** The SHA-256 of a file, or an empty string when there is no such file. */
const sumIfPresent = async (path: string): Promise<string> => {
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

/**
 * A download that failed in a way a later attempt may not: the host answered a server error, or
 * the connection failed before the body was whole. Any other refusal, such as a missing file or
 * a full disk, stays the same however often it is asked.
 */
export class DownloadError extends RefusalError {
  public override name = "DownloadError";
}

const isDownloadFailure = (error: unknown): boolean => error instanceof DownloadError;

const SUCCESS = 200;
const REDIRECTS = 300;
const SERVER_ERRORS = 500;

/** Whether writing `part` failed locally: Bun names that file, a broken transfer does not. */
export const isLocalWriteFailure = (error: unknown, part: string): boolean =>
  error instanceof Error && "path" in error && error.path === part;

/** One attempt: a successful answer's body written to `part`, or the refusal of any other. */
const attemptOf = async (url: string, part: string): Promise<void> => {
  const broken = (error: unknown): never => {
    throw new DownloadError(`${url} could not be downloaded: ${messageOf(error)}`, {
      cause: error,
    });
  };
  const response = await fetch(url, { redirect: "follow" }).catch(broken);
  const { status } = response;
  if (status >= SERVER_ERRORS) {
    throw new DownloadError(`${url} answered ${String(status)}`);
  }
  if (status < SUCCESS || status >= REDIRECTS) {
    throw new RefusalError(`${url} answered ${String(status)}; check the pinned url`);
  }
  await write(part, response).catch((error: unknown) => {
    if (!isLocalWriteFailure(error, part)) {
      return broken(error);
    }
    throw new RefusalError(`${part} could not be written: ${messageOf(error)}`, { cause: error });
  });
};

/**
 * Downloads a file to `part`, and refuses an answer that is not a success. A server error or a
 * connection that fails before the body is whole is tried again until the attempts run out; any
 * other answer, or a failed write of `part`, is refused at once: asking again cannot change it.
 */
export const download = async (
  url: string,
  part: string,
  retry: Readonly<RetryOptions> = {},
): Promise<void> => {
  await retrying(
    `downloading ${url}`,
    async () => {
      await attemptOf(url, part);
    },
    retryingOnly(isDownloadFailure, retry),
  );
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

interface PatchTarget {
  readonly name: string;
  readonly sourceRoot: string;
  readonly repoRoot: string;
}

/**
 * Checks one patch file against its pin, then applies it to the tree. `git apply` runs in the
 * tree, so the patch is named by its absolute path: the repository's root may be relative.
 */
const applyOne = async (target: Readonly<PatchTarget>, patch: Readonly<Patch>): Promise<void> => {
  const { name, repoRoot, sourceRoot } = target;
  const path = nodePath.resolve(repoRoot, patch.file).replaceAll("\\", "/");
  if (patch.sha256 === NO_SUM) {
    throw new RefusalError(
      `patch ${patch.file} of \`${name}\` has no pinned sha256; run \`bun src/pin-sums.ts pins\``,
    );
  }
  const actual = await sumIfPresent(path);
  if (actual === NO_SUM) {
    throw new RefusalError(`patch ${patch.file} of \`${name}\` is missing: ${path}`);
  }
  if (actual !== patch.sha256) {
    throw new RefusalError(
      `patch ${patch.file} of \`${name}\` has sha256 ${actual}, but the pin is ${patch.sha256}; re-pin it`,
    );
  }
  await run(["git", "-c", "core.autocrlf=false", "apply", "-p1", path], {
    cwd: sourceRoot,
    env: {
      GIT_CEILING_DIRECTORIES: dirname(sourceRoot),
      GIT_CONFIG_GLOBAL: GIT_NULL_DEVICE,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).catch((error: unknown) => {
    throw new RefusalError(`patch ${patch.file} of \`${name}\` does not apply`, { cause: error });
  });
};

/** Applies the patches one after another: each builds on the tree the one before it left. */
const applyInOrder = async (
  target: Readonly<PatchTarget>,
  patches: readonly Patch[],
): Promise<void> => {
  const [first, ...rest] = patches;
  if (first) {
    await applyOne(target, first);
    await applyInOrder(target, rest);
  }
};

/**
 * Applies a component's patches to its source tree, in order. Each patch file is checked against
 * its pin first. `git apply` runs in the tree with discovery of a repository stopped at the
 * tree's parent: inside another repository's worktree it would otherwise treat the tree as a
 * subdirectory, skip the paths it does not track, and still exit with success. It reads no
 * user or system configuration, so that the patched bytes depend on the patch alone: settings
 * such as `apply.whitespace` rewrite the lines they patch. `core.autocrlf` is also set off on
 * the command line, since Git for Windows turns it on in its built-in defaults too, where it
 * writes every patched line with CRLF.
 */
export const applyPatches = async (
  component: Readonly<Component>,
  sourceRoot: string,
  repoRoot: string,
): Promise<void> => {
  await applyInOrder({ name: component.name, repoRoot, sourceRoot }, component.patches);
};
