// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Trusting what GHCR holds: a layer is reused only when GitHub holds a build provenance
 * attestation of it, signed by the workflow that pushes the platform.
 */

import { CommandFailedError, RefusalError, mapInBatches, messageOf, run } from "./lib";
import {
  GHCR,
  IDENTITY_ANNOTATION,
  type LayerTag,
  MEDIA,
  REPO,
  type Registry,
  isIdentity,
  parseLayerTag,
} from "./oci-names";
import { type RetryOptions, retrying, retryingOnly, runRetrying } from "./retry";
import { fieldOf, textAt } from "./sbom/json";
import { CryptoHasher } from "bun";
import process from "node:process";

/**
 * The workflow every attestation must be signed by: the one that pushes and attests every layer
 * and every variant's index. A Sigstore certificate names the workflow file that defines the
 * signing job, also when another workflow calls that file, so the calling workflows do not
 * appear in it.
 */
export const SIGNER_WORKFLOW = "jmap-world/zganda-platform/.github/workflows/publish.yml";
/**
 * The ref every attestation must have been made on. gh matches `--signer-workflow` with any Git
 * ref after the workflow's path, so without this an attestation made by the signing workflow run
 * from another branch would pass.
 */
export const SOURCE_REF = "refs/heads/main";
/**
 * The platform's repository on GitHub: the one the attestations are looked up in, as
 * `gh attestation verify` requires, and the one whose artifacts may hold layers.
 */
export const SOURCE_REPOSITORY = "jmap-world/zganda-platform";
/** How many attestations are verified at once: each is a request to GitHub's API. */
const VERIFY_AT_ONCE = 4;

const isCommandFailure = (error: unknown): boolean => error instanceof CommandFailedError;

/** What `verifyAttestation` runs its command with. */
export interface VerifyDeps {
  readonly run?: (cmd: readonly string[]) => Promise<string>;
  readonly retry?: Readonly<RetryOptions>;
}

/**
 * Refuses an artefact of the platform's repository, `<repository>:<tag>` or
 * `<repository>@<digest>`, unless GitHub holds a build provenance attestation of it signed by the
 * signing workflow. An artefact of another repository is refused outright: no workflow of this
 * repository vouches for it. gh exits with an error both when the attestation does not verify
 * and when it cannot reach GitHub's API, so every such failure is tried again, and an attestation
 * that does not verify is refused after the last attempt.
 */
export const verifyAttestation = async (ref: string, deps: VerifyDeps = {}): Promise<void> => {
  if (!ref.startsWith(`${REPO}:`) && !ref.startsWith(`${REPO}@`)) {
    throw new RefusalError(
      `${ref} is not in ${REPO}: only the platform's own artefacts are verified against its workflow`,
    );
  }
  const { run: runner = run } = deps;
  const command = [
    "gh",
    "attestation",
    "verify",
    `oci://${ref}`,
    "--repo",
    SOURCE_REPOSITORY,
    "--signer-workflow",
    SIGNER_WORKFLOW,
    "--source-ref",
    SOURCE_REF,
    // Every job of the platform runs on GitHub's hosted runners.
    "--deny-self-hosted-runners",
  ];
  const verifying = retrying(
    `verifying the attestation of ${ref}`,
    async () => {
      const printed = await runner(command);
      return printed;
    },
    retryingOnly(isCommandFailure, deps.retry),
  );
  await verifying.catch((error: unknown) => {
    throw new RefusalError(
      `the attestation of ${ref} does not verify as made by ${SIGNER_WORKFLOW} on ${SOURCE_REF}: ${messageOf(error)}`,
      { cause: error },
    );
  });
};

/** What `publishedIdentities` reads from and verifies with. */
export interface PublishedDeps {
  /** Refuses an artefact, `<repository>@<digest>`, whose attestation does not verify. */
  readonly verify?: (ref: string) => Promise<void>;
  readonly registry?: Registry;
  /**
   * `<layer>@<key>` → identity, of the layers the plan needs. When given, only their tags are
   * read and verified: tags are never removed, so the registry holds every layer ever pushed.
   */
  readonly wanted?: Readonly<Map<string, string>>;
}

/** The full identity in a layer's manifest, or why it cannot be taken to be the tag's. */
const identityIn = (
  manifest: unknown,
  short: string,
): Readonly<{ identity: string; why: string }> => {
  if (fieldOf(manifest, "artifactType") !== MEDIA.layerArtifact) {
    return { identity: "", why: `its artifact type is not ${MEDIA.layerArtifact}` };
  }
  const identity = textAt(fieldOf(manifest, "annotations"), IDENTITY_ANNOTATION);
  if (!isIdentity(identity) || !identity.startsWith(short)) {
    return {
      identity: "",
      why: `its ${IDENTITY_ANNOTATION} is no identity that starts with ${short}`,
    };
  }
  return { identity, why: "" };
};

/** Why an attestation does not verify, or the empty string when it does. */
const refusalOf = async (verify: (ref: string) => Promise<void>, ref: string): Promise<string> => {
  const why = await verify(ref).then(
    () => "",
    (error: unknown) => messageOf(error),
  );
  return why;
};

/**
 * `<layer>@<key>#<identity>` of the layer at a tag, as a list of one, or none, saying why on
 * stderr, when its manifest holds no identity that matches the tag or its attestation does not
 * verify. The attestation is verified on the digest of the very manifest read, so a tag moved
 * meanwhile cannot slip another artefact in.
 */
const verifiedIdentity = async (
  found: LayerTag,
  registry: Registry,
  verify: (ref: string) => Promise<void>,
): Promise<string[]> => {
  const ref = `${registry.name}:${found.tag}`;
  const text = await runRetrying(
    "oras manifest fetch",
    ["oras", "manifest", "fetch", ...registry.flags, ref],
    { retry: registry.retry },
  );
  const digest = `sha256:${new CryptoHasher("sha256").update(text).digest("hex")}`;
  const { identity, why } = identityIn(JSON.parse(text), found.short);
  const reason = why || (await refusalOf(verify, `${registry.name}@${digest}`));
  if (reason !== "") {
    process.stderr.write(`oci: not reusing ${found.tag}: ${reason}\n`);
    return [];
  }
  return [`${found.layer}@${found.key}#${identity}`];
};

/** The layer tags of the registry, those of the wanted layers alone when they are named. */
const layerTags = async (
  registry: Registry,
  wanted?: Readonly<Map<string, string>>,
): Promise<LayerTag[]> => {
  const listed = await runRetrying(
    "oras repo tags",
    ["oras", "repo", "tags", ...registry.flags, registry.name],
    { retry: registry.retry },
  );
  const tags = listed.split("\n").flatMap((line) => parseLayerTag(line.trim()));
  if (!wanted) {
    return tags;
  }
  return tags.filter((found) =>
    (wanted.get(`${found.layer}@${found.key}`) ?? "").startsWith(found.short),
  );
};

/**
 * `<layer>@<key>#<identity>` of every published layer whose attestation verifies, its identity
 * read in full from `IDENTITY_ANNOTATION`. A layer that does not verify is left out, so the plan
 * builds it again rather than reuse what nothing vouches for.
 */
export const publishedIdentities = async (deps: PublishedDeps = {}): Promise<Set<string>> => {
  const { registry = GHCR, verify = verifyAttestation } = deps;
  const tags = await layerTags(registry, deps.wanted);
  const verified = await mapInBatches(tags, VERIFY_AT_ONCE, async (found) => {
    const identity = await verifiedIdentity(found, registry, verify);
    return identity;
  });
  return new Set(verified.flat());
};
