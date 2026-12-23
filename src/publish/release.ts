// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Releasing one variant once it is decided: its index is pushed under a dated tag with its SBOMs
 * attached, then attested, and the variant's own tag moves to it last, only once its attestation
 * verifies, so that a consumer following the tag never meets an index without one. A release can
 * run long after its decision, when the failed jobs of an old run are run again, so what may have
 * changed since, the variant's current index and the cold rebuilds' holds, is read again.
 */

import {
  GHCR,
  IDENTITY_ANNOTATION,
  KEY_ANNOTATION,
  LAYER_ANNOTATION,
  MEDIA,
  RUN_ANNOTATION,
  type Registry,
  VARIANT_ANNOTATION,
  type VariantIndex,
  attach,
  datedTag,
  moveTag,
  pushIndex,
  variantIndex,
  verifyAttestation,
} from "../oci";
import { RefusalError, mapInBatches } from "../lib";
import { fetchManifest, tagsOf } from "./ghcr";
import { fieldOf, isObject, itemsOf, textAt, textOf } from "../sbom/json";
import { heldText, holdsOn } from "../publish";
import { CREATED } from "./variant";
import { file } from "bun";
import { join } from "node:path/posix";
import { layerNameOf } from "../layer-names";
import { readReproStatus } from "./status";

/** How many layers are read at once: each is a request to GHCR. */
const AT_ONCE = 4;
const NONE = 0;

/** The SBOM files the SBOM job writes for a variant, each with its media type. */
const SBOMS = [
  { mediaType: MEDIA.cyclonedx, name: "sbom.cdx.json" },
  { mediaType: MEDIA.spdx, name: "sbom.spdx.json" },
] as const;

/** An object's values as text, for the annotations of an index read back. */
const textsOf = (value: unknown): Record<string, string> => {
  if (!isObject(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, each]: readonly [string, unknown]) => [name, textOf(each)]),
  );
};

/** The index in a file the decision wrote, rebuilt and checked to be byte for byte the same. */
const readIndex = async (path: string): Promise<VariantIndex> => {
  const text = await file(path).text();
  const parsed: unknown = JSON.parse(text);
  const annotations = textsOf(fieldOf(parsed, "annotations"));
  const layers = itemsOf(fieldOf(parsed, "manifests")).map((entry) => ({
    digest: textAt(entry, "digest"),
    layer: layerNameOf(textAt(fieldOf(entry, "annotations"), LAYER_ANNOTATION)),
    size: Number(fieldOf(entry, "size")),
  }));
  const index = variantIndex(annotations[VARIANT_ANNOTATION] ?? "", layers, annotations);
  if (JSON.stringify(index) !== text) {
    throw new RefusalError(`${path} is not an index as a variant's decision writes one`);
  }
  return index;
};

/**
 * Pushes a variant's index under its dated tag, which never moves, attaches its SBOMs from
 * `sboms`, and returns the index's digest. The variant's own tag is left where it is.
 */
export const pushVariantIndex = async (
  path: string,
  sboms: string,
  runId: string,
): Promise<string> => {
  const index = await readIndex(path);
  const variant = index.annotations[VARIANT_ANNOTATION] ?? "";
  const created = index.annotations[CREATED] ?? "";
  const digest = await pushIndex(index, datedTag(variant, created, runId));
  await Promise.all(
    SBOMS.map(async ({ mediaType, name }) => {
      await attach({ created, mediaType, path: join(sboms, name), subject: digest });
    }),
  );
  return digest;
};

/** How the tag of a released variant is moved: where, and how the attestation is verified. */
export interface MoveDeps {
  readonly registry?: Registry;
  readonly verify?: (ref: string) => Promise<void>;
}

/**
 * The run that decided an index. One without the annotation was made before indexes had it, and
 * so before every index that has it: it counts as the oldest.
 */
const runOf = (index: unknown): number =>
  Number(textAt(fieldOf(index, "annotations"), RUN_ANNOTATION));

/** Refuses an index of an older run than the variant's current one, which it would replace. */
const checkNewest = async (index: unknown, variant: string, registry: Registry): Promise<void> => {
  const tags = await tagsOf(registry);
  if (!tags.has(variant)) {
    return;
  }
  const { manifest: current } = await fetchManifest(registry, `:${variant}`);
  if (runOf(current) > runOf(index)) {
    throw new RefusalError(
      `the index is of run ${String(runOf(index))}, but the later run ${String(runOf(current))} has released ${variant} since`,
    );
  }
};

/** Refuses an index that lists a layer a cold rebuild holds at the identity the layer has. */
const checkHolds = async (index: unknown, variant: string, registry: Registry): Promise<void> => {
  const entries = itemsOf(fieldOf(index, "manifests"));
  const layers = await mapInBatches(entries, AT_ONCE, async (entry) => {
    const { manifest } = await fetchManifest(registry, `@${textAt(entry, "digest")}`);
    const annotations = fieldOf(entry, "annotations");
    return {
      identity: textAt(fieldOf(manifest, "annotations"), IDENTITY_ANNOTATION),
      key: textAt(annotations, KEY_ANNOTATION),
      layer: textAt(annotations, LAYER_ANNOTATION),
    };
  });
  const repro = await readReproStatus(registry);
  const holding = holdsOn(
    layers,
    repro.flatMap((each) => each.holds),
  );
  if (holding.length > NONE) {
    throw new RefusalError(`${variant} is held: ${heldText(holding)}`);
  }
};

/**
 * Moves a variant's tag to its index at `digest`, once the index's attestation verifies. It
 * refuses an artefact that is not an index of that variant, since a tag moved to the wrong index
 * would hand consumers another variant's libraries; an index of an older run than the current
 * one; and an index with a layer that a cold rebuild holds. The runs of one platform's workflow
 * never overlap, so no other release moves the tag between the checks and the move.
 */
export const moveVariantTag = async (
  digest: string,
  variant: string,
  deps: Readonly<MoveDeps> = {},
): Promise<void> => {
  const { registry = GHCR, verify = verifyAttestation } = deps;
  const { manifest } = await fetchManifest(registry, `@${digest}`);
  if (
    textAt(manifest, "artifactType") !== MEDIA.variantIndex ||
    textAt(fieldOf(manifest, "annotations"), VARIANT_ANNOTATION) !== variant
  ) {
    throw new RefusalError(`${registry.name}@${digest} is not an index of ${variant}`);
  }
  await verify(`${registry.name}@${digest}`);
  await checkHolds(manifest, variant, registry);
  await checkNewest(manifest, variant, registry);
  await moveTag(digest, variant, registry);
};
