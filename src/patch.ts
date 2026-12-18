// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Component, Patch } from "./pins";
import { NO_SUM, sumIfPresent } from "./fetch";
import { RefusalError, run } from "./lib";
import { dirname } from "node:path/posix";
import { hostStepEnv } from "./host-fence";
import nodePath from "node:path";

/**
 * Git reads "/dev/null" as the empty file on every platform: Git for Windows maps the name to its
 * null device itself, and fails on Windows' own name for it, `\\.\nul`.
 */
const GIT_NULL_DEVICE = "/dev/null";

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
    env: hostStepEnv(
      {
        GIT_CEILING_DIRECTORIES: dirname(sourceRoot),
        GIT_CONFIG_GLOBAL: GIT_NULL_DEVICE,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      ["git"],
    ),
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
