// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type EnsureRecordDeps,
  type Referrer,
  ensureLayerRecord,
  newReferrersIndex,
  referrersTag,
  repairReferrers,
  withReferrer,
} from "../src/publish/layer-record";
import { MEDIA, type Registry, pushLayer } from "../src/oci";
import { afterAll, expect, test } from "bun:test";
import { built, layout, manifestAt, removeRoot } from "./oci-support";
import { fieldOf, itemsOf, textAt } from "../src/sbom/json";
import { INDEX_MEDIA_TYPE } from "../src/oci-index";
import { expectRefusal } from "./pins-support";
import { fetchManifest } from "../src/publish/ghcr";
import { run } from "../src/lib";
import { write } from "bun";

afterAll(removeRoot);

const HEX_DIGITS = 64;
const SUBJECT = `sha256:${"a".repeat(HEX_DIGITS)}`;
const RECORD = `sha256:${"b".repeat(HEX_DIGITS)}`;
const OTHER = `sha256:${"c".repeat(HEX_DIGITS)}`;
const TRIES = 3;
const ONCE = 1;
const SIZE = 500;
const PATH = "/out/fonts-all.record.json";

const entryOf = (digest: string): Referrer => ({
  annotations: { "org.opencontainers.image.created": "2026-01-01T00:00:00Z" },
  artifactType: MEDIA.record,
  digest,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  size: SIZE,
});

test("a referrers index is made for the record when the registry holds none", () => {
  expect(newReferrersIndex(entryOf(RECORD))).toEqual({
    manifests: [entryOf(RECORD)],
    mediaType: INDEX_MEDIA_TYPE,
    schemaVersion: 2,
  });
});

test("the record is added to an index that lost it, and every other entry stays", () => {
  const held = { manifests: [entryOf(OTHER)], mediaType: INDEX_MEDIA_TYPE, schemaVersion: 2 };
  const { added, index } = withReferrer(held, entryOf(RECORD));
  expect(added).toBe(true);
  expect(fieldOf(index, "manifests")).toEqual([entryOf(OTHER), entryOf(RECORD)]);
  expect(textAt(index, "mediaType")).toBe(INDEX_MEDIA_TYPE);
});

test("an index that lists the record already is left as it is", () => {
  const held = { manifests: [entryOf(RECORD)], mediaType: INDEX_MEDIA_TYPE, schemaVersion: 2 };
  expect(withReferrer(held, entryOf(RECORD))).toEqual({ added: false, index: held });
});

test("referrers are listed under the subject's digest with a dash for the colon", () => {
  expect(referrersTag(SUBJECT)).toBe(`sha256-${"a".repeat(HEX_DIGITS)}`);
});

/** A registry whose record lookup answers from a list, and the calls made to it. */
const scripted = (
  answers: readonly (readonly string[])[],
): {
  readonly repaired: string[][];
  readonly looked: string[];
  readonly deps: EnsureRecordDeps;
} => {
  const repaired: string[][] = [];
  const looked: string[] = [];
  const deps = {
    find: async (_registry: Registry, subject: string): Promise<string[]> => {
      const answer = answers[looked.length] ?? [];
      looked.push(subject);
      await Promise.resolve();
      return [...answer];
    },
    repair: async (_registry: Registry, subject: string, record: string): Promise<void> => {
      repaired.push([subject, record]);
      await Promise.resolve();
    },
    sleep: async (): Promise<void> => {
      await Promise.resolve();
    },
    tries: TRIES,
  };
  return { deps, looked, repaired };
};

test("a record the lookup finds is left as it is", async () => {
  const { deps, looked, repaired } = scripted([[RECORD]]);
  expect(await ensureLayerRecord(SUBJECT, PATH, deps)).toEqual({
    digest: RECORD,
    repaired: false,
  });
  expect(looked).toEqual([SUBJECT]);
  expect(repaired).toEqual([]);
});

test("a record the lookup misses is listed again, and the result says so", async () => {
  const { deps, repaired } = scripted([[], [RECORD]]);
  expect(await ensureLayerRecord(SUBJECT, PATH, deps)).toEqual({
    digest: RECORD,
    repaired: true,
  });
  expect(repaired).toEqual([[SUBJECT, PATH]]);
});

test("a record still missing after the last try fails, after a bounded number of tries", async () => {
  const { deps, looked, repaired } = scripted([]);
  await expectRefusal(ensureLayerRecord(SUBJECT, PATH, deps), ["has no record attached"]);
  expect(looked).toHaveLength(TRIES);
  expect(repaired).toHaveLength(TRIES - ONCE);
});

/** The digests the referrers index under the subject's tag lists. */
const listedUnder = async (registry: Registry, subject: string): Promise<string[]> => {
  const index = await manifestAt(registry, `:${referrersTag(subject)}`);
  return itemsOf(fieldOf(index, "manifests")).map((entry) => textAt(entry, "digest"));
};

/**
 * Pushes, under the layer's referrers tag, the index another tool left in place of the one that
 * listed its record: one entry of its own, here the manifest of a second layer.
 */
const loseRecord = async (registry: Registry, digest: string, dir: string): Promise<string> => {
  const other = await pushLayer(await built("fonts", "all"), registry);
  const { size } = await fetchManifest(registry, `@${other}`);
  const otherEntry = Object.assign(entryOf(other), { artifactType: MEDIA.layerArtifact, size });
  const path = `${dir}.lost-index.json`;
  await write(
    path,
    JSON.stringify({ manifests: [otherEntry], mediaType: INDEX_MEDIA_TYPE, schemaVersion: 2 }),
  );
  await run([
    "oras",
    "manifest",
    "push",
    ...registry.flags,
    "--media-type",
    INDEX_MEDIA_TYPE,
    `${registry.name}:${referrersTag(digest)}`,
    path,
  ]);
  return other;
};

test("the repair writes the record into an index that lost it, as the push wrote it", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  const other = await loseRecord(registry, digest, layer.record);
  expect(await listedUnder(registry, digest)).toEqual([other]);
  await repairReferrers(registry, digest, layer.record);
  const [kept, record = "", ...more] = await listedUnder(registry, digest);
  expect([kept, more]).toEqual([other, []]);
  const manifest = await manifestAt(registry, `@${record}`);
  expect([
    textAt(manifest, "artifactType"),
    textAt(fieldOf(manifest, "subject"), "digest"),
  ]).toEqual([MEDIA.record, digest]);
});

test("a repair of an index that lists the record already adds nothing", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  await loseRecord(registry, digest, layer.record);
  await repairReferrers(registry, digest, layer.record);
  const listed = await listedUnder(registry, digest);
  await repairReferrers(registry, digest, layer.record);
  expect(await listedUnder(registry, digest)).toEqual(listed);
});

test("the repair makes the index when the registry holds none", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  await repairReferrers(registry, digest, layer.record);
  const index = await manifestAt(registry, `:${referrersTag(digest)}`);
  const [entry] = itemsOf(fieldOf(index, "manifests"));
  expect(textAt(entry, "artifactType")).toBe(MEDIA.record);
  expect(fieldOf(entry, "annotations")).toEqual({
    "org.opencontainers.image.created": "1970-01-01T00:00:00Z",
  });
});

test("a pushed layer's record is found by the lookup a build uses to pull it", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  const { digest: record, repaired } = await ensureLayerRecord(digest, layer.record, {
    registry,
  });
  expect(record).toMatch(/^sha256:[0-9a-f]{64}$/u);
  expect(repaired).toBe(false);
});
