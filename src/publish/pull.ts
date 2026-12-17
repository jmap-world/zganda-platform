// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Taking a published layer from GHCR in place of an artifact of the run: its archive and its
 * record, written under the names a layer job uploads them with, so that the same unpacking reads
 * both. A layer is taken only when its attestation verifies on the digest of the manifest read,
 * and its record only when it describes exactly that layer and archive.
 */

import { type Below, readBelow } from "../below";
import {
  GHCR,
  IDENTITY_ANNOTATION,
  MEDIA,
  type Registry,
  layerTag,
  verifyAttestation,
} from "../oci";
import { RefusalError, eachInOrder } from "../lib";
import { archiveName, recordName } from "../build-inputs";
import { fetchManifest, readingGhcr } from "./ghcr";
import { fieldOf, itemsOf, textAt } from "../sbom/json";
import { file } from "bun";
import { join } from "node:path/posix";
import { recordFrom } from "../sbom/records";
import { runRetrying } from "../retry";

/** How a layer is taken from the registry. */
export interface PullDeps {
  readonly registry?: Registry;
  readonly verify?: (ref: string) => Promise<void>;
  /** Takes the record alone, for a job that reads records and unpacks nothing. */
  readonly recordOnly?: boolean;
}

/** A layer of a plan with whether this run builds it, as the plan's JSON gives it. */
export interface Placed extends Below {
  readonly build: boolean;
}

const FIRST = 0;

/** The layers listed in a file, each with whether this run builds it. */
export const readPlaced = async (path: string): Promise<Placed[]> => {
  const below = await readBelow(path);
  const parsed: unknown = JSON.parse(await file(path).text());
  const flags = itemsOf(parsed).map((entry) => fieldOf(entry, "build"));
  return below.map((entry, index) => {
    const build = flags[index];
    if (typeof build !== "boolean") {
      throw new RefusalError(
        `${path}: ${entry.layer}@${entry.key} needs \`build\`, whether this run builds it`,
      );
    }
    return { build, identity: entry.identity, key: entry.key, layer: entry.layer };
  });
};

/** The digest of a layer manifest's one blob, its archive, refused unless titled as built. */
const archiveDigestOf = (manifest: unknown, layer: Below): string => {
  const [blob] = itemsOf(fieldOf(manifest, "layers"));
  const title = textAt(fieldOf(blob, "annotations"), "org.opencontainers.image.title");
  const name = archiveName(layer.layer, layer.key);
  if (title !== name || textAt(blob, "mediaType") !== MEDIA.layerBlob) {
    throw new RefusalError(
      `the published ${layer.layer}@${layer.key} holds \`${title}\`, not its archive ${name}`,
    );
  }
  return textAt(blob, "digest");
};

/** The digest of the record attached to a layer's manifest, the first when there are several. */
const recordDigestOf = async (registry: Registry, subject: string): Promise<string> => {
  const text = await readingGhcr(`listing the referrers of ${subject}`, async () => {
    const listed = await runRetrying(
      "oras discover",
      [
        "oras",
        "discover",
        ...registry.flags,
        "--format",
        "json",
        "--artifact-type",
        MEDIA.record,
        `${registry.name}@${subject}`,
      ],
      { retry: registry.retry },
    );
    return listed;
  });
  const found = itemsOf(fieldOf(JSON.parse(text), "referrers")).map((entry) =>
    textAt(entry, "digest"),
  );
  const digest = found.at(FIRST) ?? "";
  if (digest === "") {
    throw new RefusalError(`${registry.name}@${subject} has no record attached`);
  }
  return digest;
};

/** Refuses a record that is not of the layer, its identity and the archive published. */
const checkRecord = async (path: string, layer: Below, archive: string): Promise<void> => {
  const record = recordFrom(JSON.parse(await file(path).text()), path);
  const sameLayer =
    record.layer === layer.layer && record.key === layer.key && record.identity === layer.identity;
  if (!sameLayer || `sha256:${record.archiveSha256}` !== archive) {
    throw new RefusalError(
      `${path} does not describe the published ${layer.layer}@${layer.key} (${layer.identity}) and its archive ${archive}`,
    );
  }
};

/**
 * The digest of the manifest at a layer's tag and of its archive, refused unless the manifest is
 * a layer's and holds the layer's full identity.
 */
const layerManifest = async (
  layer: Readonly<Below>,
  registry: Registry,
): Promise<{ digest: string; archive: string }> => {
  const tag = layerTag(layer.layer, layer.key, layer.identity);
  const { digest, manifest } = await fetchManifest(registry, `:${tag}`);
  const identity = textAt(fieldOf(manifest, "annotations"), IDENTITY_ANNOTATION);
  if (textAt(manifest, "artifactType") !== MEDIA.layerArtifact || identity !== layer.identity) {
    throw new RefusalError(
      `${registry.name}:${tag} is not the layer ${layer.layer}@${layer.key} of identity ${layer.identity}`,
    );
  }
  return { archive: archiveDigestOf(manifest, layer), digest };
};

/**
 * Pulls a published layer into `dir` as `<layer>-<key>.tar.gz` and `<layer>-<key>.record.json`.
 * The manifest at its tag must be a layer's, hold its full identity and carry an attestation that
 * verifies; oras checks the archive against the digest the manifest names.
 */
export const pullLayer = async (
  layer: Readonly<Below>,
  dir: string,
  deps: Readonly<PullDeps> = {},
): Promise<void> => {
  const { registry = GHCR, verify = verifyAttestation } = deps;
  const { archive, digest } = await layerManifest(layer, registry);
  await verify(`${registry.name}@${digest}`);
  const record = await recordDigestOf(registry, digest);
  await readingGhcr(`pulling ${registry.name}@${digest}`, async () => {
    const pull = async (ref: string): Promise<void> => {
      await runRetrying("oras pull", ["oras", "pull", ...registry.flags, "-o", dir, ref], {
        retry: registry.retry,
      });
    };
    await pull(`${registry.name}@${record}`);
    if (deps.recordOnly !== true) {
      await pull(`${registry.name}@${digest}`);
    }
  });
  await checkRecord(join(dir, recordName(layer.layer, layer.key)), layer, archive);
};

/** Pulls every published layer of a list, those this run does not build, one after another. */
export const pullPublished = async (
  layers: readonly Placed[],
  dir: string,
  deps: PullDeps = {},
): Promise<string> => {
  const published = layers.filter((entry) => !entry.build);
  await eachInOrder(published, async (entry) => {
    await pullLayer(entry, dir, deps);
  });
  return published.map((entry) => `${entry.layer}@${entry.key}`).join("\n");
};
