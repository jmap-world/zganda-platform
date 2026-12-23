// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The names of the platform's artefacts in GHCR: the repository, media types, annotations, tags. */

import { LAYERS, layerKey, layerNamed } from "./layers";
import { VARIANTS, variantById } from "./platform";
import type { LayerName } from "./layer-names";
import { RefusalError } from "./lib";
import type { RetryOptions } from "./retry";

/** The GHCR repository every artefact of the platform is pushed to. */
export const REPO = "ghcr.io/jmap-world/zganda-platform";

/** The media types of the platform's artefacts, their files and their referrers. */
export const MEDIA = {
  cyclonedx: "application/vnd.cyclonedx+json",
  layerArtifact: "application/vnd.zganda.platform.layer.v1",
  layerBlob: "application/vnd.zganda.platform.layer.v1.tar+gzip",
  platformStatus: "application/vnd.zganda.platform.platform-status.v1+json",
  record: "application/vnd.zganda.platform.record.v1+json",
  reproStatus: "application/vnd.zganda.platform.repro-status.v1+json",
  spdx: "application/spdx+json",
  variantIndex: "application/vnd.zganda.platform.variant.v1",
  variantStatus: "application/vnd.zganda.platform.variant-status.v1+json",
} as const;

/** The annotation of a layer's manifest that holds its full identity; its tag holds half. */
export const IDENTITY_ANNOTATION = "dev.zganda.platform.identity";
/** The annotation of each entry of a variant's index that names the layer it is. */
export const LAYER_ANNOTATION = "dev.zganda.platform.layer";
/** The annotation of each entry of a variant's index that names the layer's key. */
export const KEY_ANNOTATION = "dev.zganda.platform.key";
/** The annotation of a variant's index that names the variant. */
export const VARIANT_ANNOTATION = "dev.zganda.platform.variant";

/**
 * The annotation of a variant's index that names the workflow run that decided to release it. A
 * run keeps its id when it is run again, and a later run has a greater one, so the ids tell which
 * of two indexes is the newer; the time an index was made does not, since a decision taken again
 * makes a new one.
 */
export const RUN_ANNOTATION = "dev.zganda.platform.run";

/** Where artefacts are pushed and read: a registry's repository, or an OCI image layout. */
export interface Registry {
  /** The repository, or the layout's directory, that a `:<tag>` or `@<digest>` follows. */
  readonly name: string;
  /** The options oras needs to reach it. */
  readonly flags: readonly string[];
  /** How a request that fails is tried again; the defaults of `retrying` when absent. */
  readonly retry?: Readonly<RetryOptions>;
}

/** The platform's repository in GHCR. */
export const GHCR: Registry = { flags: [], name: REPO };

const IDENTITY = /^[0-9a-f]{64}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
/** A tag as the OCI distribution spec allows it. */
const TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/u;
const RUN_ID = /^[0-9]+$/u;
/** A date and time as RFC 3339 writes it, which the OCI spec requires of `created`. */
const RFC_3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
/** How much of the identity a layer's tag holds: enough to tell layers apart at a glance. */
const TAG_IDENTITY_LENGTH = 32;
const TAG_IDENTITY = /^[0-9a-f]{32}$/u;
const LAYER_TAG_PREFIX = "layer-";
const DATE_LENGTH = 10;
const START = 0;

/** Whether a text is a layer identity: 64 lowercase hexadecimal digits. */
export const isIdentity = (text: string): boolean => IDENTITY.test(text);

/** Refuses a text that is not a layer identity. */
export const checkIdentity = (identity: string): void => {
  if (!isIdentity(identity)) {
    throw new RefusalError(
      `\`${identity}\` is not a layer identity: give the 64 hexadecimal digits the plan computed`,
    );
  }
};

/** Refuses a text that is not a SHA-256 digest as OCI writes it. */
export const checkDigest = (digest: string): void => {
  if (!DIGEST.test(digest)) {
    throw new RefusalError(`\`${digest}\` is not a digest: give \`sha256:\` and 64 hex digits`);
  }
};

/** Refuses a text that is not an OCI tag. */
export const checkTag = (tag: string): void => {
  if (!TAG.test(tag)) {
    throw new RefusalError(`\`${tag}\` is not an OCI tag`);
  }
};

/** Refuses a text that is not an RFC 3339 date and time, naming what it is for. */
export const checkCreated = (created: string, what: string): void => {
  if (!RFC_3339.test(created)) {
    throw new RefusalError(`${what} is \`${created}\`, not an RFC 3339 date and time`);
  }
};

/** Refuses a text that is not the id of a workflow run. */
export const checkRunId = (runId: string): void => {
  if (!RUN_ID.test(runId)) {
    throw new RefusalError(`\`${runId}\` is not a workflow run id: give its decimal digits`);
  }
};

/** Every key a layer is built for: the platforms, the variants, or `all`. */
const keysOf = (layer: LayerName): string[] => {
  const spec = layerNamed(layer);
  if (spec.scope === "all") {
    return [layerKey(spec)];
  }
  return [...new Set(VARIANTS.map((variant) => layerKey(spec, variant)))];
};

/**
 * The tag of a layer: `layer-<layer>-<key>-` and the first 32 hex digits of its identity, which
 * leaves headroom within a tag's 128 characters for longer layer names and keys. The manifest
 * holds the identity in full in `IDENTITY_ANNOTATION`, and that is what is compared.
 */
export const layerTag = (layer: LayerName, key: string, identity: string): string => {
  checkIdentity(identity);
  const keys = keysOf(layer);
  if (!keys.includes(key)) {
    throw new RefusalError(
      `\`${key}\` is not a key of layer \`${layer}\`: use one of ${keys.join(", ")}`,
    );
  }
  return `${LAYER_TAG_PREFIX}${layer}-${key}-${identity.slice(START, TAG_IDENTITY_LENGTH)}`;
};

/**
 * The tag a variant's index is pushed under and that never moves: the variant, the day in UTC
 * of `created` (RFC 3339, as the index's annotation holds it) and the workflow run. The variant's
 * own id is the tag that moves to it once it is pushed and its attestation verifies.
 */
export const datedTag = (variant: string, created: string, runId: string): string => {
  variantById(variant);
  checkCreated(created, "the time of the index");
  checkRunId(runId);
  const day = new Date(created).toISOString().slice(START, DATE_LENGTH).replaceAll("-", "");
  return `${variant}-${day}-${runId}`;
};

/** A layer's tag, read back into the layer, key and the half of the identity it holds. */
export interface LayerTag {
  readonly tag: string;
  readonly layer: LayerName;
  readonly key: string;
  readonly short: string;
}

/** Every tag prefix a layer can have, `layer-<layer>-<key>-`, with its layer and key. */
const TAG_PREFIXES: readonly Readonly<{ key: string; layer: LayerName; prefix: string }>[] =
  LAYERS.flatMap((spec) =>
    keysOf(spec.name).map((key) => ({
      key,
      layer: spec.name,
      prefix: `${LAYER_TAG_PREFIX}${spec.name}-${key}-`,
    })),
  );

/**
 * The layer, key and half identity a tag names, as a list of at most one. Layer names and keys
 * hold hyphens, so the tag is matched against every prefix a layer can have, and the rest must be
 * the 32 digits of a half identity. A tag of a layer or key that no longer exists, and every
 * other tag, gives none.
 */
export const parseLayerTag = (tag: string): LayerTag[] =>
  TAG_PREFIXES.filter(
    ({ prefix }) => tag.startsWith(prefix) && TAG_IDENTITY.test(tag.slice(prefix.length)),
  ).map(({ key, layer, prefix }) => ({ key, layer, short: tag.slice(prefix.length), tag }));
