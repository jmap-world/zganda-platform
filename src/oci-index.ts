// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** A variant's OCI image index: the manifests of every layer it is made of. */

import {
  KEY_ANNOTATION,
  LAYER_ANNOTATION,
  MEDIA,
  RUN_ANNOTATION,
  VARIANT_ANNOTATION,
  checkCreated,
  checkDigest,
  checkRunId,
} from "./oci-names";
import type { LayerName } from "./layer-names";
import { RefusalError } from "./lib";
import { layersOfVariant } from "./layers";
import { variantById } from "./platform";

export const INDEX_MEDIA_TYPE = "application/vnd.oci.image.index.v1+json";
const MANIFEST_MEDIA_TYPE = "application/vnd.oci.image.manifest.v1+json";
const SCHEMA_VERSION = 2;
const CREATED = "org.opencontainers.image.created";
/** The annotations every variant's index carries besides the variant: the OCI spec's, and its run. */
const INDEX_ANNOTATIONS = [
  CREATED,
  "org.opencontainers.image.revision",
  "org.opencontainers.image.source",
  RUN_ANNOTATION,
] as const;
const NONE = 0;
const NO_SIZE = 0;

/** One entry of a variant's index: a layer's manifest. */
export interface IndexEntry {
  readonly mediaType: typeof MANIFEST_MEDIA_TYPE;
  readonly artifactType: typeof MEDIA.layerArtifact;
  readonly digest: string;
  readonly size: number;
  readonly annotations: Readonly<Record<string, string>>;
}

/** A variant's OCI image index. */
export interface VariantIndex {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly mediaType: typeof INDEX_MEDIA_TYPE;
  readonly artifactType: typeof MEDIA.variantIndex;
  readonly manifests: readonly IndexEntry[];
  readonly annotations: Readonly<Record<string, string>>;
}

/** A layer of a variant, as its index lists it: its manifest's digest and size. */
export interface IndexedLayer {
  readonly digest: string;
  readonly size: number;
  readonly layer: LayerName;
}

/** Refuses annotations that lack one every index carries, or that name another variant. */
const checkIndexAnnotations = (
  variant: string,
  annotations: Readonly<Record<string, string>>,
): void => {
  const missing = INDEX_ANNOTATIONS.filter((name) => (annotations[name] ?? "") === "");
  if (missing.length > NONE) {
    throw new RefusalError(`the index of ${variant} needs the annotations ${missing.join(", ")}`);
  }
  checkCreated(annotations[CREATED] ?? "", CREATED);
  checkRunId(annotations[RUN_ANNOTATION] ?? "");
  const named = annotations[VARIANT_ANNOTATION] ?? variant;
  if (named !== variant) {
    throw new RefusalError(`${VARIANT_ANNOTATION} is \`${named}\`, but the index is of ${variant}`);
  }
};

/** What is wrong with the layers given for a variant: each must be one of its layers, once. */
const layerProblems = (
  variant: string,
  wanted: readonly LayerName[],
  given: readonly LayerName[],
): string[] => {
  const twice = new Set(given.filter((layer, index) => given.indexOf(layer) !== index));
  return [
    ...[...twice].map((layer) => `${layer} is given twice`),
    ...wanted.filter((layer) => !given.includes(layer)).map((layer) => `${layer} is missing`),
    ...given
      .filter((layer) => !wanted.includes(layer))
      .map((layer) => `${layer} is not a layer of ${variant}`),
  ];
};

/** Refuses layers that are not exactly the variant's, or a manifest without a digest or size. */
const checkIndexLayers = (
  variant: string,
  wanted: readonly LayerName[],
  layers: readonly IndexedLayer[],
): void => {
  const problems = layerProblems(
    variant,
    wanted,
    layers.map((entry) => entry.layer),
  );
  if (problems.length > NONE) {
    throw new RefusalError(
      `the index of ${variant} lists every layer it is made of, once: ${problems.join("; ")}`,
    );
  }
  for (const entry of layers) {
    checkDigest(entry.digest);
    if (!Number.isSafeInteger(entry.size) || entry.size <= NO_SIZE) {
      throw new RefusalError(`the manifest of ${entry.layer} has no size: ${String(entry.size)}`);
    }
  }
};

/**
 * The OCI image index of a variant: every layer it is made of, in build order, each entry
 * annotated with its layer and key so that a consumer finds a layer by name; and the index
 * annotated with when, by which run and from which commit it was built, and which variant it is.
 */
export const variantIndex = (
  variant: string,
  layers: readonly IndexedLayer[],
  annotations: Readonly<Record<string, string>>,
): VariantIndex => {
  const wanted = layersOfVariant(variantById(variant));
  checkIndexLayers(
    variant,
    wanted.map((entry) => entry.layer),
    layers,
  );
  checkIndexAnnotations(variant, annotations);
  const manifests = wanted.map(({ key, layer }): IndexEntry => {
    const { digest, size } = layers.find((entry) => entry.layer === layer) ?? {
      digest: "",
      size: NO_SIZE,
    };
    return {
      annotations: { [KEY_ANNOTATION]: key, [LAYER_ANNOTATION]: layer },
      artifactType: MEDIA.layerArtifact,
      digest,
      mediaType: MANIFEST_MEDIA_TYPE,
      size,
    };
  });
  return {
    annotations: Object.fromEntries([
      ...Object.entries(annotations),
      [VARIANT_ANNOTATION, variant],
    ]),
    artifactType: MEDIA.variantIndex,
    manifests,
    mediaType: INDEX_MEDIA_TYPE,
    schemaVersion: SCHEMA_VERSION,
  };
};
