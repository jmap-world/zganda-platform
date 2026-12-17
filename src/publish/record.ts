// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * A record in GHCR: one JSON file, the only file of an artefact of its media type, under its tag.
 * A newer record moves the tag; the older ones stay, as every artefact does.
 */

import { file, write } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import type { Registry } from "../oci";
import { join } from "node:path/posix";
import { readingGhcr } from "./ghcr";
import { runRetrying } from "../retry";
import { tmpdir } from "node:os";

/** Where a record is kept: its tag and its media type. */
export interface RecordKind {
  readonly tag: string;
  readonly mediaType: string;
}

/** Runs `step` with a fresh temporary directory, removed afterwards. */
const inTemporary = async <Result>(step: (dir: string) => Promise<Result>): Promise<Result> => {
  const dir = await mkdtemp(join(tmpdir(), "zganda-status-"));
  try {
    const result = await step(dir);
    return result;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/** Pushes a record as the one file of an artefact of its media type, under its tag. */
export const pushRecord = async (
  kind: Readonly<RecordKind>,
  value: unknown,
  registry: Registry,
): Promise<void> => {
  await inTemporary(async (dir) => {
    const name = `${kind.tag}.json`;
    await write(join(dir, name), JSON.stringify(value));
    await runRetrying(
      "oras push",
      [
        "oras",
        "push",
        ...registry.flags,
        "--artifact-type",
        kind.mediaType,
        `${registry.name}:${kind.tag}`,
        `${name}:${kind.mediaType}`,
      ],
      { retry: registry.retry, run: { cwd: dir } },
    );
  });
};

/**
 * The record under a tag, as a list of one, or none when `tags`, the registry's tags as listed
 * once by the caller, do not hold it yet.
 */
export const readRecord = async (
  kind: Readonly<RecordKind>,
  tags: Readonly<Set<string>>,
  registry: Registry,
): Promise<unknown[]> => {
  if (!tags.has(kind.tag)) {
    return [];
  }
  const text = await readingGhcr(`reading ${registry.name}:${kind.tag}`, async () => {
    const read = await inTemporary(async (dir) => {
      await runRetrying(
        "oras pull",
        ["oras", "pull", ...registry.flags, "-o", dir, `${registry.name}:${kind.tag}`],
        { retry: registry.retry },
      );
      const found = await file(join(dir, `${kind.tag}.json`)).text();
      return found;
    });
    return read;
  });
  const parsed: unknown = JSON.parse(text);
  return [parsed];
};
