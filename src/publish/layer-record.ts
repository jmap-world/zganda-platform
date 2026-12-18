// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Making sure a published layer's record can be found. GHCR has no referrers API, so each tool
 * that attaches a referrer keeps the list of an artefact's referrers in one image index under the
 * tag `sha256-<hex>`, which it reads and writes again. When the attestation is pushed seconds
 * after the record, the index it writes can leave the record out. The record's manifest stays in
 * the registry, but a build looking for it finds none, and every build that needs the layer would
 * fail. A publish therefore looks the record up as a build does and, while it is missing, adds it
 * to that index itself. Attaching the record again would not do: oras skips pushing a manifest
 * the registry already holds, and the index is rewritten only when a manifest is pushed.
 */

import { GHCR, type Registry, attach, recordAttachment } from "../oci";
import { sleep as bunSleep, write } from "bun";
import { fetchManifest, tagsOf } from "./ghcr";
import { fieldOf, itemsOf, textAt } from "../sbom/json";
import { mkdtemp, rm } from "node:fs/promises";
import { INDEX_MEDIA_TYPE } from "../oci-index";
import { RefusalError } from "../lib";
import { checkDigest } from "../oci-names";
import { join } from "node:path/posix";
import { layerRecords } from "./pull";
import process from "node:process";
import { runRetrying } from "../retry";
import { tmpdir } from "node:os";

/** A manifest as an image index lists it, with what a referrers index adds. */
export interface Referrer {
  readonly mediaType: string;
  readonly digest: string;
  readonly size: number;
  readonly artifactType: string;
  readonly annotations: Readonly<Record<string, string>>;
}

const SCHEMA_VERSION = 2;

/** The fields of an object as name and value, none for anything else. */
const entriesOf = (value: unknown): [string, unknown][] => {
  if (typeof value === "object" && value !== null) {
    return Object.entries(value);
  }
  return [];
};

/** A referrers index that lists `entry` alone, for a subject the registry lists none for. */
export const newReferrersIndex = (entry: Readonly<Referrer>): unknown => ({
  manifests: [entry],
  mediaType: INDEX_MEDIA_TYPE,
  schemaVersion: SCHEMA_VERSION,
});

/**
 * The referrers index with `entry` listed, and whether it had to be added: an index that lists
 * the digest already is returned as it is. Every other field and entry of the index is kept.
 */
export const withReferrer = (
  index: unknown,
  entry: Readonly<Referrer>,
): Readonly<{ index: unknown; added: boolean }> => {
  const listed = itemsOf(fieldOf(index, "manifests"));
  if (listed.some((item) => textAt(item, "digest") === entry.digest)) {
    return { added: false, index };
  }
  const merged = Object.fromEntries([...entriesOf(index), ["manifests", [...listed, entry]]]);
  return { added: true, index: merged };
};

/** The tag under which a registry without a referrers API lists an artefact's referrers. */
export const referrersTag = (subject: string): string => subject.replace(":", "-");

/** The fields of an object, each as text: a manifest's annotations. */
const textFields = (value: unknown): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const [name, field] of entriesOf(value)) {
    fields[name] = String(field);
  }
  return fields;
};

/** A record's manifest as the referrers index lists it, as oras writes the entry. */
const referrerOf = async (registry: Registry, digest: string): Promise<Referrer> => {
  const { manifest, size } = await fetchManifest(registry, `@${digest}`);
  return {
    annotations: textFields(fieldOf(manifest, "annotations")),
    artifactType: textAt(manifest, "artifactType"),
    digest,
    mediaType: textAt(manifest, "mediaType"),
    size,
  };
};

/** Pushes an image index under a tag. */
const pushTagged = async (registry: Registry, tag: string, index: unknown): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "zganda-referrers-"));
  try {
    const path = join(dir, "index.json");
    await write(path, JSON.stringify(index));
    const ref = `${registry.name}:${tag}`;
    await runRetrying(
      `pushing ${ref}`,
      ["oras", "manifest", "push", ...registry.flags, "--media-type", INDEX_MEDIA_TYPE, ref, path],
      { retry: registry.retry },
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/** The referrers index under a tag with `entry` listed, made new when the tag does not exist. */
const indexWith = async (
  registry: Registry,
  tag: string,
  entry: Readonly<Referrer>,
): Promise<Readonly<{ index: unknown; added: boolean }>> => {
  const tags = await tagsOf(registry);
  if (!tags.has(tag)) {
    return { added: true, index: newReferrersIndex(entry) };
  }
  const held = await fetchManifest(registry, `:${tag}`);
  return withReferrer(held.manifest, entry);
};

/**
 * Lists the layer's record in the referrers index under `sha256-<hex>`. The record is attached
 * first, which pushes its manifest only when the registry lacks it and gives its digest either
 * way; then its entry is added to the index the registry holds, or to a new one, and the index is
 * pushed under its tag, which oras does not skip.
 */
export const repairReferrers = async (
  registry: Registry,
  subject: string,
  record: string,
): Promise<void> => {
  const digest = await attach(await recordAttachment(record, subject), registry);
  const entry = await referrerOf(registry, digest);
  const tag = referrersTag(subject);
  const { added, index } = await indexWith(registry, tag, entry);
  if (added) {
    await pushTagged(registry, tag, index);
  }
};

/** How the record is looked for and listed again, and how often. */
export interface EnsureRecordDeps {
  readonly registry?: Registry;
  readonly find?: (registry: Registry, subject: string) => Promise<string[]>;
  readonly repair?: (registry: Registry, subject: string, record: string) => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** How many times the record is looked for; it is listed again after each miss but the last. */
  readonly tries?: number;
}

/** The record found, and whether it had to be listed again first. */
export interface EnsuredRecord {
  readonly digest: string;
  readonly repaired: boolean;
}

const TRIES = 4;
/**
 * The wait before the next lookup, doubled after each: GHCR has been seen to show a tag's new
 * manifest to every reader a few seconds after the push.
 */
const FIRST_WAIT_MS = 10_000;
const DOUBLE = 2;
const ONE = 1;
const FIRST = 0;

/**
 * Returns the digest of the record attached to a layer's manifest, listing the record at
 * `record` in the referrers index whenever the lookup builds use finds none, and refuses when
 * the last lookup still finds none.
 */
export const ensureLayerRecord = async (
  subject: string,
  record: string,
  deps: Readonly<EnsureRecordDeps> = {},
): Promise<EnsuredRecord> => {
  const {
    find = layerRecords,
    registry = GHCR,
    repair = repairReferrers,
    sleep = bunSleep,
    tries = TRIES,
  } = deps;
  checkDigest(subject);
  const from = async (tried: number, waitMs: number): Promise<EnsuredRecord> => {
    const listed = await find(registry, subject);
    const found = listed.at(FIRST) ?? "";
    if (found !== "") {
      return { digest: found, repaired: tried > ONE };
    }
    if (tried >= tries) {
      throw new RefusalError(
        `${registry.name}@${subject} has no record attached after ${String(tried)} lookups, though its referrers index was written again after each miss`,
      );
    }
    process.stderr.write(
      `${registry.name}@${subject} has no record attached; listing it in its referrers index again\n`,
    );
    await repair(registry, subject, record);
    await sleep(waitMs);
    return from(tried + ONE, waitMs * DOUBLE);
  };
  const ensured = await from(ONE, FIRST_WAIT_MS);
  return ensured;
};
