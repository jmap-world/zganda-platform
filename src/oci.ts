// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The platform's artefacts in GHCR, pushed and read with oras: each layer is an OCI artefact
 * tagged by its layer, key and identity; each variant is an OCI image index of its layers; the
 * records and SBOMs are referrers of what they describe. docs/OCI.md lists the media types, tags
 * and annotations.
 */

export {
  GHCR,
  IDENTITY_ANNOTATION,
  KEY_ANNOTATION,
  LAYER_ANNOTATION,
  RUN_ANNOTATION,
  MEDIA,
  REPO,
  type Registry,
  VARIANT_ANNOTATION,
  datedTag,
  layerTag,
} from "./oci-names";
export { type IndexedLayer, type VariantIndex, variantIndex } from "./oci-index";
export {
  type Attachment,
  type LayerUpload,
  attach,
  moveTag,
  pushIndex,
  pushLayer,
  recordAttachment,
} from "./oci-push";
export {
  type PublishedDeps,
  SIGNER_WORKFLOW,
  SOURCE_REF,
  SOURCE_REPOSITORY,
  type VerifyDeps,
  publishedIdentities,
  verifyAttestation,
} from "./oci-verify";
