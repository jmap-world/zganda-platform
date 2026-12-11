// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Asset, type Component, type Patch, sourceOf } from "./pins";
import { RefusalError, messageOf, run, sha256File } from "./lib";
import { basename, dirname, join } from "node:path/posix";
import { fetch, sleep, write } from "bun";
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

/** How often a download is tried, and how long it waits before the second attempt. */
export interface RetryPolicy {
  readonly attempts: number;
  readonly delayMs: number;
}

/**
 * Five attempts, 2, 4, 8 and then 16 seconds apart: the hosts of some sources now and then answer
 * a server error, or refuse the connection, for a while, and a little later they do not.
 */
const RETRY: RetryPolicy = { attempts: 5, delayMs: 2000 };
const SERVER_ERRORS = 500;
const DOUBLE = 2;

/** The answer to one attempt, or what kept the host from giving one. */
const attemptOf = async (url: string): Promise<Response | Error> => {
  try {
    return await fetch(url, { redirect: "follow" });
  } catch (error) {
    return new RefusalError(`${url} could not be reached: ${messageOf(error)}`);
  }
};

/**
 * The answer to a download, tried again after a server error or a failed connection until the
 * attempts run out.
 */
const answerOf = async (
  url: string,
  { attempts, delayMs }: RetryPolicy,
  attempt = ONE,
): Promise<Response> => {
  const answer = await attemptOf(url);
  const last = attempt >= attempts;
  if (answer instanceof Error) {
    if (last) {
      throw answer;
    }
  } else if (answer.status < SERVER_ERRORS || last) {
    return answer;
  }
  await sleep(delayMs * DOUBLE ** (attempt - ONE));
  const again = await answerOf(url, { attempts, delayMs }, attempt + ONE);
  return again;
};

/**
 * Downloads a file to `part`, and refuses an answer that is not a success. A server error or a
 * failed connection is tried again; any other answer is refused at once, since asking again
 * cannot change it.
 */
export const download = async (
  url: string,
  part: string,
  retry: RetryPolicy = RETRY,
): Promise<void> => {
  const response = await answerOf(url, retry);
  if (!response.ok) {
    throw new RefusalError(`${url} answered ${String(response.status)}; check the pinned url`);
  }
  await write(part, response);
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

/**
 * Unpacks an archive into `dest` with the environment's `tar` and returns the one directory it
 * holds. An archive that does not hold exactly one top-level directory is refused: later steps
 * build from that directory and cannot guess which entry is the source.
 */
export const unpackSource = async (archive: string, dest: string): Promise<string> => {
  if (!TAR_ARCHIVES.some((suffix) => archive.endsWith(suffix))) {
    throw new RefusalError(`cannot unpack ${archive}: only ${TAR_ARCHIVES.join(", ")} are known`);
  }
  await rm(dest, { force: true, recursive: true });
  await mkdir(dest, { recursive: true });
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
