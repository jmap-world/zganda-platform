// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * What one variant's release decision reads: its layers as GHCR holds them, whether each
 * verifies, its current index, the cold rebuilds' holds, and what its smoke and SBOM jobs left
 * behind. Reading the layers back from the registry, rather than passing their digests between
 * jobs, means the decision is about what consumers will fetch.
 */

import {
  GHCR,
  IDENTITY_ANNOTATION,
  type IndexedLayer,
  RUN_ANNOTATION,
  type Registry,
  type VariantIndex,
  layerTag,
  variantIndex,
  verifyAttestation,
} from "../oci";
import { RefusalError, mapInBatches, messageOf } from "../lib";
import {
  type StoredLayer,
  type VariantDecision,
  type VariantResult,
  decideVariant,
} from "../publish";
import { fetchManifest, tagsOf } from "./ghcr";
import { fieldOf, itemsOf, textAt } from "../sbom/json";
import { file, write } from "bun";
import type { Below } from "../below";
import { join } from "node:path/posix";
import process from "node:process";
import { readReproStatus } from "./status";

/** How many layers are read and verified at once: each is a request to GHCR and to GitHub. */
const AT_ONCE = 4;
const NONE = 0;
/** The annotation of an index that says when it was made, as RFC 3339 without fractions. */
export const CREATED = "org.opencontainers.image.created";
const MILLISECONDS = /\.\d{3}Z$/u;
/** The file a decision is written to, which the variant's status job reads. */
export const DECISION_FILE = "decision.json";
const DECIDED = ["publish", "unchanged", "held", "failed"] as const;

/** What one variant's decision is taken from. */
export interface VariantInputs {
  readonly variant: string;
  /** Every layer the variant is made of, in build order, as the plan's `smoke` lists them. */
  readonly layers: readonly Below[];
  /** Where the smoke job's artifact was downloaded: `passed` is there when every check passed. */
  readonly smoke: string;
  /** Where the SBOM job's artifact was downloaded: both SBOMs, once validated. */
  readonly sbom: string;
  /** The annotations a new index carries: when, in which run, from which commit, and where. */
  readonly annotations: Readonly<Record<string, string>>;
  readonly registry?: Registry;
  readonly verify?: (ref: string) => Promise<void>;
}

/** The decision, and the variant's new index when it is to be published. */
export interface Decided {
  readonly decision: VariantDecision;
  readonly index: readonly VariantIndex[];
}

/** A layer as GHCR holds it, at most one, with whether its attestation verifies. */
interface Found {
  /** None when the registry holds no layer of the planned identity. */
  readonly layer: readonly (IndexedLayer & StoredLayer)[];
  readonly verified: boolean;
}

/** Where layers are read, and how their attestations are verified. */
interface Reading {
  readonly registry: Registry;
  readonly verify: (ref: string) => Promise<void>;
  readonly tags: Readonly<Set<string>>;
}

/** Whether a file exists. */
const exists = async (path: string): Promise<boolean> => {
  const there = await file(path).exists();
  return there;
};

/** Whether an attestation verifies, saying why on stderr when it does not. */
const verifies = async (reading: Readonly<Reading>, ref: string): Promise<boolean> => {
  const verified = await reading.verify(ref).then(
    () => true,
    (error: unknown) => {
      process.stderr.write(`decide: ${ref} does not verify: ${messageOf(error)}\n`);
      return false;
    },
  );
  return verified;
};

/** Where layers and indexes are read. */
export type Looking = Pick<Reading, "registry" | "tags">;

/** One layer as the registry holds it at the planned identity, as a list of one, or none. */
export const storedLayer = async (
  wanted: Readonly<Below>,
  reading: Readonly<Looking>,
): Promise<(IndexedLayer & StoredLayer)[]> => {
  const tag = layerTag(wanted.layer, wanted.key, wanted.identity);
  if (!reading.tags.has(tag)) {
    return [];
  }
  const { digest, manifest, size } = await fetchManifest(reading.registry, `:${tag}`);
  if (textAt(fieldOf(manifest, "annotations"), IDENTITY_ANNOTATION) !== wanted.identity) {
    return [];
  }
  return [{ digest, identity: wanted.identity, key: wanted.key, layer: wanted.layer, size }];
};

/** Reads one layer from the registry and verifies its attestation. */
const findLayer = async (wanted: Readonly<Below>, reading: Readonly<Reading>): Promise<Found> => {
  const layer = await storedLayer(wanted, reading);
  const verified = await Promise.all(
    layer.map(async (each) => {
      const ok = await verifies(reading, `${reading.registry.name}@${each.digest}`);
      return ok;
    }),
  );
  return { layer, verified: verified.length > NONE && verified.every(Boolean) };
};

/**
 * The layer digests of the variant's current index, as a list of one, or none when it was never
 * published.
 */
export const currentIndex = async (
  variant: string,
  reading: Readonly<Looking>,
): Promise<(readonly string[])[]> => {
  if (!reading.tags.has(variant)) {
    return [];
  }
  const { manifest } = await fetchManifest(reading.registry, `:${variant}`);
  return [itemsOf(fieldOf(manifest, "manifests")).map((entry) => textAt(entry, "digest"))];
};

/** Whether the smoke test passed and both SBOMs were written, from the jobs' artifacts. */
const leftBehind = async (
  inputs: Readonly<VariantInputs>,
): Promise<{ smoke: boolean; sbom: boolean }> => {
  const [smoke, cyclonedx, spdx] = await Promise.all([
    exists(join(inputs.smoke, "passed")),
    exists(join(inputs.sbom, "sbom.cdx.json")),
    exists(join(inputs.sbom, "sbom.spdx.json")),
  ]);
  return { sbom: cyclonedx && spdx, smoke };
};

/** The variant's result, and the layers its index would list, from the registry and files. */
const resultOf = async (
  inputs: Readonly<VariantInputs>,
  reading: Readonly<Reading>,
): Promise<{ result: VariantResult; layers: (IndexedLayer & StoredLayer)[] }> => {
  const found = await mapInBatches([...inputs.layers], AT_ONCE, async (layer) => {
    const each = await findLayer(layer, reading);
    return each;
  });
  const layers = found.flatMap((each) => each.layer);
  const { sbom, smoke } = await leftBehind(inputs);
  const result = {
    attested: found.every((each) => each.verified),
    built: layers.length === inputs.layers.length,
    layers,
    sbom,
    smoke,
    variant: inputs.variant,
  };
  return { layers, result };
};

/**
 * Decides one variant from the registry and its jobs' artifacts, and builds its new index when
 * it is to be published.
 */
export const decideOne = async (inputs: Readonly<VariantInputs>): Promise<Decided> => {
  const registry = inputs.registry ?? GHCR;
  const reading = {
    registry,
    tags: await tagsOf(registry),
    verify: inputs.verify ?? verifyAttestation,
  };
  const [{ layers, result }, published, repro] = await Promise.all([
    resultOf(inputs, reading),
    currentIndex(inputs.variant, reading),
    readReproStatus(registry),
  ]);
  const [current] = published;
  const decision = decideVariant(inputs.variant, result, {
    current,
    holds: repro.flatMap((each) => each.holds),
  });
  if (decision.state !== "publish") {
    return { decision, index: [] };
  }
  return { decision, index: [variantIndex(inputs.variant, layers, inputs.annotations)] };
};

/** Where the decision reads from and writes to, and the run it belongs to. */
export interface DecideRequest {
  readonly variant: string;
  readonly layers: readonly Below[];
  readonly smoke: string;
  readonly sbom: string;
  readonly out: string;
  /** The commit the run built, for the index's `org.opencontainers.image.revision`. */
  readonly revision: string;
  /** The id of the run, for the index's `RUN_ANNOTATION`. */
  readonly runId: string;
  /** The repository's URL, for the index's `org.opencontainers.image.source`. */
  readonly source: string;
}

/**
 * Decides one variant, writes `decision.json`, the variant, state and reason, and, when it is to
 * be published, `index.json`, its new index, into `out`; returns the step output `state`.
 */
export const decideVariantRun = async (request: Readonly<DecideRequest>): Promise<string> => {
  const { decision, index } = await decideOne({
    annotations: {
      [CREATED]: new Date().toISOString().replace(MILLISECONDS, "Z"),
      [RUN_ANNOTATION]: request.runId,
      "org.opencontainers.image.revision": request.revision,
      "org.opencontainers.image.source": request.source,
    },
    layers: request.layers,
    sbom: request.sbom,
    smoke: request.smoke,
    variant: request.variant,
  });
  await Promise.all([
    write(
      join(request.out, DECISION_FILE),
      JSON.stringify({ reason: decision.reason, state: decision.state, variant: request.variant }),
    ),
    ...index.map(async (each) => {
      await write(join(request.out, "index.json"), JSON.stringify(each));
    }),
  ]);
  return `state=${decision.state}`;
};

/**
 * The decision a variant's run wrote, as a list of one, or none when the run stopped before
 * deciding.
 */
export const readDecision = async (path: string, variant: string): Promise<VariantDecision[]> => {
  const found = file(path);
  if (!(await found.exists())) {
    return [];
  }
  const value: unknown = await found.json();
  const state = textAt(value, "state");
  const known = DECIDED.find((each) => each === state);
  if (textAt(value, "variant") !== variant || typeof known !== "string") {
    throw new RefusalError(`${path} is not a decision about ${variant}`);
  }
  return [{ reason: textAt(value, "reason"), state: known }];
};
