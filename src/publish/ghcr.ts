// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** Reading GHCR for the scheduled workflows, with a failure that says what the read needs. */

import { REPO, type Registry } from "../oci";
import { RefusalError, messageOf } from "../lib";
import { Buffer } from "node:buffer";
import { CryptoHasher } from "bun";
import { runRetrying } from "../retry";

/**
 * What every read of GHCR needs. GHCR refuses to list the tags of a package that does not exist,
 * and the first package is created by hand, not by a workflow; and gh and the attest actions take
 * their registry credentials from the login that oras writes.
 */
export const PRECONDITION = `the GHCR package ${REPO} exists, and the job is logged in to ghcr.io (\`oras login ghcr.io\`)`;

/** Runs a read of the registry; when it fails, the error says what the read needs. */
export const readingGhcr = async <Result>(
  what: string,
  step: () => Promise<Result>,
): Promise<Result> => {
  const result = await step().catch((error: unknown) => {
    throw new RefusalError(`${what} failed (${messageOf(error)}); it needs that ${PRECONDITION}`, {
      cause: error,
    });
  });
  return result;
};

/** Every tag of the registry. */
export const tagsOf = async (registry: Registry): Promise<Set<string>> => {
  const listed = await readingGhcr(`listing the tags of ${registry.name}`, async () => {
    const text = await runRetrying(
      "oras repo tags",
      ["oras", "repo", "tags", ...registry.flags, registry.name],
      { retry: registry.retry },
    );
    return text;
  });
  return new Set(
    listed
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  );
};

/** A manifest as the registry holds it: its digest, the SHA-256 of its bytes, and its JSON. */
export interface Fetched {
  readonly digest: string;
  readonly size: number;
  readonly manifest: unknown;
}

/** The manifest at a tag (`:<tag>`) or digest (`@<digest>`) of the registry. */
export const fetchManifest = async (registry: Registry, at: string): Promise<Fetched> => {
  const text = await readingGhcr(`reading ${registry.name}${at}`, async () => {
    const fetched = await runRetrying(
      "oras manifest fetch",
      ["oras", "manifest", "fetch", ...registry.flags, `${registry.name}${at}`],
      { retry: registry.retry },
    );
    return fetched;
  });
  return {
    digest: `sha256:${new CryptoHasher("sha256").update(text).digest("hex")}`,
    manifest: JSON.parse(text),
    size: Buffer.byteLength(text),
  };
};
