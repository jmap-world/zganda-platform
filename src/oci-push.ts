// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Pushing the platform's artefacts with oras: layers, the variants' indexes, their tags, and the
 * files attached to them as referrers. Nothing here deletes an artefact or removes a tag, so every
 * digest an application's history names stays fetchable.
 */

import { CryptoHasher, file, write } from "bun";
import {
  GHCR,
  IDENTITY_ANNOTATION,
  MEDIA,
  type Registry,
  checkDigest,
  checkTag,
  layerTag,
} from "./oci-names";
import { INDEX_MEDIA_TYPE, type VariantIndex } from "./oci-index";
import { RefusalError, sha256File } from "./lib";
import { archiveName, recordName } from "./build-inputs";
import { basename, dirname, join } from "node:path/posix";
import { mkdtemp, rm } from "node:fs/promises";
import type { LayerRecord } from "./build-layer";
import { recordFrom } from "./sbom/records";
import { runRetrying } from "./retry";
import { tmpdir } from "node:os";

/** A layer's files as its build wrote them, and the identity and tag it is pushed under. */
export interface LayerUpload {
  /** `<layer>-<key>.tar.gz`. */
  readonly archive: string;
  /** `<layer>-<key>.record.json`, beside it or not. */
  readonly record: string;
  readonly tag: string;
  readonly identity: string;
}

/** A file attached to an artefact, as a referrer of the given type. */
export interface Attachment {
  /** The digest of the artefact it describes. */
  readonly subject: string;
  readonly path: string;
  readonly mediaType: string;
  /** The time the referrer's manifest says it was created, as RFC 3339: that of the artefact. */
  readonly created: string;
}

const MS_PER_SECOND = 1000;
const FIRST = 0;
const MILLISECONDS = /\.\d{3}Z$/u;

/**
 * The time a layer's manifest says it was created: its source date epoch, as RFC 3339. oras
 * writes the time of the push otherwise, and the same archive pushed again would then get another
 * digest. Its record's referrer is given the same time, for the same reason.
 */
const createdOf = (epoch: number): string =>
  new Date(epoch * MS_PER_SECOND).toISOString().replace(MILLISECONDS, "Z");

/** Runs `step` with a fresh temporary directory, removed afterwards. */
const inTemporary = async <Result>(step: (dir: string) => Promise<Result>): Promise<Result> => {
  const dir = await mkdtemp(join(tmpdir(), "zganda-oci-"));
  try {
    const result = await step(dir);
    return result;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/**
 * Runs an oras command that pushes one manifest, from `cwd` so that each file's title is its name
 * and not its path, and returns the manifest's digest: the SHA-256 of the manifest oras wrote
 * out, which is the one it pushed. A push that fails is tried again: the same files and
 * annotations, the creation time included, give the same manifest, so a push that reached the
 * registry before it failed changes nothing.
 */
const pushed = async (
  args: readonly string[],
  cwd: string,
  registry: Registry,
): Promise<string> => {
  const digest = await inTemporary(async (dir) => {
    const manifest = join(dir, "manifest.json");
    await runRetrying(
      `oras ${args.at(FIRST) ?? ""}`,
      ["oras", ...args, "--export-manifest", manifest],
      {
        retry: registry.retry,
        run: { cwd },
      },
    );
    const sum = await sha256File(manifest);
    return `sha256:${sum}`;
  });
  return digest;
};

/** The record at a path, read and checked. */
const readRecord = async (path: string): Promise<LayerRecord> => {
  const text = await file(path)
    .text()
    .catch((error: unknown) => {
      throw new RefusalError(`${path} is missing: give the record the build wrote`, {
        cause: error,
      });
    });
  return recordFrom(JSON.parse(text), path);
};

/** Refuses files not named as the build of the record's layer names them. */
const checkNames = (record: LayerRecord, upload: LayerUpload): void => {
  const { key, layer } = record;
  const names = [
    [upload.archive, archiveName(layer, key)],
    [upload.record, recordName(layer, key)],
  ] as const;
  for (const [path, name] of names) {
    if (basename(path) !== name) {
      throw new RefusalError(
        `${path} is not named ${name}, as the build of ${layer}@${key} names it`,
      );
    }
  }
};

/**
 * Refuses a layer that a planned build did not write, or that is not the one its record, its
 * identity and its tag name: a layer built by hand, or a file passed in the wrong place, never
 * reaches the registry.
 */
const checkPublishable = (record: LayerRecord, upload: LayerUpload): void => {
  if (!record.planned) {
    throw new RefusalError(
      `${upload.record} is not the record of a planned build: only a layer built with \`--identity\` and \`--probed\`, after its host checks, is published`,
    );
  }
  const { identity, key, layer } = record;
  if (upload.identity !== identity) {
    throw new RefusalError(
      `the identity to push is ${upload.identity}, but ${upload.record} is of ${identity}`,
    );
  }
  const tag = layerTag(layer, key, identity);
  if (upload.tag !== tag) {
    throw new RefusalError(`the tag to push is ${upload.tag}, but the layer's tag is ${tag}`);
  }
  checkNames(record, upload);
};

/**
 * Attaches a file to an artefact as a referrer and returns the referrer's digest: a record to
 * its layer, an SBOM to its variant's index. The referrer's manifest carries the creation time
 * given, so that the same file attached again is the same referrer and not a second one.
 */
export const attach = async (
  attachment: Attachment,
  registry: Registry = GHCR,
): Promise<string> => {
  const { created, mediaType, path, subject } = attachment;
  checkDigest(subject);
  const digest = await pushed(
    [
      "attach",
      ...registry.flags,
      "--artifact-type",
      mediaType,
      "--annotation",
      `org.opencontainers.image.created=${created}`,
      `${registry.name}@${subject}`,
      `${basename(path)}:${mediaType}`,
    ],
    dirname(path),
    registry,
  );
  return digest;
};

/**
 * A layer's record as it is attached to the layer's manifest, with the time the build's record
 * names, so that the same record always makes the same referrer manifest.
 */
export const recordAttachment = async (record: string, subject: string): Promise<Attachment> => {
  const read = await readRecord(record);
  return { created: createdOf(read.epoch), mediaType: MEDIA.record, path: record, subject };
};

/**
 * Pushes a layer's archive as an OCI artefact under its tag, with its full identity in
 * `IDENTITY_ANNOTATION`, attaches its record, and returns the artefact's digest. Only a layer
 * whose record marks it as built by a planned run that passed its host checks is pushed, and only
 * when the archive is the one the record names.
 */
export const pushLayer = async (
  upload: LayerUpload,
  registry: Registry = GHCR,
): Promise<string> => {
  const { archive, identity, record, tag } = upload;
  const read = await readRecord(record);
  checkPublishable(read, upload);
  const sum = await sha256File(archive);
  if (sum !== read.archiveSha256) {
    throw new RefusalError(
      `${archive} has the SHA-256 ${sum}, but its record names ${read.archiveSha256}`,
    );
  }
  const created = createdOf(read.epoch);
  const digest = await pushed(
    [
      "push",
      ...registry.flags,
      "--artifact-type",
      MEDIA.layerArtifact,
      "--annotation",
      `${IDENTITY_ANNOTATION}=${identity}`,
      "--annotation",
      `org.opencontainers.image.created=${created}`,
      `${registry.name}:${tag}`,
      `${basename(archive)}:${MEDIA.layerBlob}`,
    ],
    dirname(archive),
    registry,
  );
  await attach(await recordAttachment(record, digest), registry);
  return digest;
};

/** Pushes a variant's index under a tag and returns its digest, the SHA-256 of its bytes. */
export const pushIndex = async (
  index: VariantIndex,
  tag: string,
  registry: Registry = GHCR,
): Promise<string> => {
  checkTag(tag);
  const text = JSON.stringify(index);
  await inTemporary(async (dir) => {
    const path = join(dir, "index.json");
    await write(path, text);
    const ref = `${registry.name}:${tag}`;
    await runRetrying(
      `pushing ${ref}`,
      ["oras", "manifest", "push", ...registry.flags, "--media-type", INDEX_MEDIA_TYPE, ref, path],
      { retry: registry.retry },
    );
  });
  return `sha256:${new CryptoHasher("sha256").update(text).digest("hex")}`;
};

/** Points a tag at a digest; the manifest it pointed at before stays, under its digest. */
export const moveTag = async (
  digest: string,
  tag: string,
  registry: Registry = GHCR,
): Promise<void> => {
  checkDigest(digest);
  checkTag(tag);
  await runRetrying(
    `tagging ${registry.name}@${digest} as ${tag}`,
    ["oras", "tag", ...registry.flags, `${registry.name}@${digest}`, tag],
    { retry: registry.retry },
  );
};
