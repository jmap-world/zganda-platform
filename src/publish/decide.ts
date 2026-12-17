// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * What the nightly's publish decision reads: each variant's layers as GHCR holds them after the
 * layers were pushed, whether each verifies, the variants' current indexes, and what the smoke
 * and SBOM jobs left behind. Reading the layers back from the registry, rather than passing their
 * digests between jobs, means the decision is about what consumers will fetch.
 */

import {
  GHCR,
  IDENTITY_ANNOTATION,
  type IndexedLayer,
  type Registry,
  type VariantIndex,
  layerTag,
  variantIndex,
  verifyAttestation,
} from "../oci";
import { type SmokeEntry, smokeMatrix } from "../smoke/matrix";
import { type VariantResult, decidePublish } from "../publish";
import { fetchManifest, tagsOf } from "./ghcr";
import { fieldOf, itemsOf, textAt } from "../sbom/json";
import { mapInBatches, messageOf } from "../lib";
import type { Below } from "../below";
import type { BlockedPlatform } from "../blocked";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";

/** How many layers are read and verified at once: each is a request to GHCR and to GitHub. */
const AT_ONCE = 4;

/** What the decision is taken from. */
export interface DecideInputs {
  /** A platform's plan, as `bun src/plan.ts --platform` prints it. */
  readonly plan: unknown;
  /** Where the smoke jobs' artifacts were downloaded, one directory `smoke-<variant>` each. */
  readonly smoke: string;
  /** Where the SBOM jobs' artifacts were downloaded, one directory `sbom-<variant>` each. */
  readonly sbom: string;
  readonly blocked: readonly BlockedPlatform[];
  readonly reproHold: boolean;
  /** The annotations every new index carries: when, from which commit, and the repository. */
  readonly annotations: Readonly<Record<string, string>>;
  readonly registry?: Registry;
  readonly verify?: (ref: string) => Promise<void>;
}

/** The decision, and the index of each variant it publishes. */
export interface Decided {
  readonly publish: string[];
  readonly hold: string[];
  readonly unchanged: string[];
  readonly reason: string;
  readonly indexes: ReadonlyMap<string, VariantIndex>;
}

/** A layer as GHCR holds it, at most one, with whether its attestation verifies. */
interface Found {
  readonly name: string;
  /** None when the registry holds no layer of the planned identity. */
  readonly layer: readonly IndexedLayer[];
  readonly verified: boolean;
}

/** Whether a file exists. */
const exists = async (path: string): Promise<boolean> => {
  const there = await file(path).exists();
  return there;
};

/** Where layers are read, and how their attestations are verified. */
interface Reading {
  readonly registry: Registry;
  readonly verify: (ref: string) => Promise<void>;
  readonly tags: Readonly<Set<string>>;
}

/** Whether an attestation verifies, saying why on stderr when it does not. */
const verifies = async (
  reading: Readonly<Reading>,
  name: string,
  ref: string,
): Promise<boolean> => {
  const verified = await reading.verify(ref).then(
    () => true,
    (error: unknown) => {
      process.stderr.write(`decide: ${name} does not verify: ${messageOf(error)}\n`);
      return false;
    },
  );
  return verified;
};

/** Reads one layer from the registry and verifies its attestation. */
const findLayer = async (wanted: Readonly<Below>, reading: Readonly<Reading>): Promise<Found> => {
  const name = `${wanted.layer}@${wanted.key}`;
  const missing = { layer: [], name, verified: false };
  const tag = layerTag(wanted.layer, wanted.key, wanted.identity);
  if (!reading.tags.has(tag)) {
    return missing;
  }
  const { digest, manifest, size } = await fetchManifest(reading.registry, `:${tag}`);
  if (textAt(fieldOf(manifest, "annotations"), IDENTITY_ANNOTATION) !== wanted.identity) {
    return missing;
  }
  const verified = await verifies(reading, name, `${reading.registry.name}@${digest}`);
  return { layer: [{ digest, layer: wanted.layer, size }], name, verified };
};

/** The layer digests of each variant's current index, for the variants that have one. */
const currentIndexes = async (
  variants: readonly string[],
  reading: Readonly<Reading>,
): Promise<Map<string, readonly string[]>> => {
  const published = variants.filter((variant) => reading.tags.has(variant));
  const read = await mapInBatches(published, AT_ONCE, async (variant) => {
    const { manifest } = await fetchManifest(reading.registry, `:${variant}`);
    const digests = itemsOf(fieldOf(manifest, "manifests")).map((entry) => textAt(entry, "digest"));
    return [variant, digests] as const;
  });
  return new Map(read);
};

/** One variant's result, with the layers its index would list. */
interface Gathered {
  readonly result: VariantResult;
  readonly layers: readonly IndexedLayer[];
}

/** Whether a variant's smoke test passed and its SBOMs were written, from the jobs' artifacts. */
const leftBehind = async (
  inputs: Readonly<DecideInputs>,
  variant: string,
): Promise<{ smoke: boolean; sbom: boolean }> => {
  const sbomDir = join(inputs.sbom, `sbom-${variant}`);
  const [smoke, cyclonedx, spdx] = await Promise.all([
    exists(join(inputs.smoke, `smoke-${variant}`, "passed")),
    exists(join(sbomDir, "sbom.cdx.json")),
    exists(join(sbomDir, "sbom.spdx.json")),
  ]);
  return { sbom: cyclonedx && spdx, smoke };
};

/** One variant's result, from the layers found and the jobs' artifacts. */
const resultOf = async (
  inputs: Readonly<DecideInputs>,
  entry: Readonly<SmokeEntry>,
  found: Readonly<Map<string, Found>>,
): Promise<Gathered> => {
  const own = entry.layers.map(
    (layer) =>
      found.get(`${layer.layer}@${layer.key}`) ?? { layer: [], name: layer.layer, verified: false },
  );
  const layers = own.flatMap((each) => each.layer);
  const { sbom, smoke } = await leftBehind(inputs, entry.variant);
  const result = {
    attested: own.every((each) => each.verified),
    built: layers.length === entry.layers.length,
    layers: layers.map((each) => each.digest),
    sbom,
    smoke,
    variant: entry.variant,
  };
  return { layers, result };
};

/** Every variant's result, and the layers its index would list, from the registry and files. */
const resultsOf = async (
  inputs: Readonly<DecideInputs>,
  reading: Readonly<Reading>,
): Promise<Gathered[]> => {
  const entries = smokeMatrix(inputs.plan);
  const unique = new Map(
    entries.flatMap((entry) => entry.layers).map((layer) => [`${layer.layer}@${layer.key}`, layer]),
  );
  const found = await mapInBatches([...unique.values()], AT_ONCE, async (layer) => {
    const each = await findLayer(layer, reading);
    return each;
  });
  const byName = new Map(found.map((each) => [each.name, each]));
  const results = await Promise.all(
    entries.map(async (entry) => {
      const each = await resultOf(inputs, entry, byName);
      return each;
    }),
  );
  return results;
};

/**
 * Decides the nightly from the registry and the jobs' artifacts, and builds the index of each
 * variant it publishes.
 */
export const decide = async (inputs: Readonly<DecideInputs>): Promise<Decided> => {
  const registry = inputs.registry ?? GHCR;
  const reading = {
    registry,
    tags: await tagsOf(registry),
    verify: inputs.verify ?? verifyAttestation,
  };
  const found = await resultsOf(inputs, reading);
  const results = found.map((each) => each.result);
  const current = await currentIndexes(
    results.map((result) => result.variant),
    reading,
  );
  const decision = decidePublish({
    blocked: inputs.blocked,
    current,
    reproHold: inputs.reproHold,
    results,
  });
  const indexes = new Map(
    found
      .filter((each) => decision.publish.includes(each.result.variant))
      .map((each) => [
        each.result.variant,
        variantIndex(each.result.variant, each.layers, inputs.annotations),
      ]),
  );
  return Object.assign(decision, { indexes });
};
