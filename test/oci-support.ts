// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, file, write } from "bun";
import {
  type IndexedLayer,
  type LayerUpload,
  MEDIA,
  type Registry,
  layerTag,
  pushLayer,
} from "../src/oci";
import { archiveName, recordName } from "../src/build-inputs";
import { fieldOf, itemsOf, textAt } from "../src/sbom/json";
import { mapInBatches, run, sha256File } from "../src/lib";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { Buffer } from "node:buffer";
import type { LayerName } from "../src/layer-names";
import { join } from "node:path/posix";
import { layersOfVariant } from "../src/layers";
import { tmpdir } from "node:os";
import { variantById } from "../src/platform";

export const WINDOWS = "windows-x64-release-x86-64-v3";
export const MACOS = "macos-arm64-release-apple-m1";

/** The annotations every variant's index needs, as a release gives them. */
export const ANNOTATIONS = {
  "dev.zganda.platform.run": "20000000002",
  "org.opencontainers.image.created": "2026-12-16T05:17:00Z",
  "org.opencontainers.image.revision": "a82bdc9a82bdc9a82bdc9a82bdc9a82bdc9a82bd",
  "org.opencontainers.image.source": "https://github.com/jmap-world/zganda-platform",
};

const root = await mkdtemp(join(tmpdir(), "oci-test-"));
const STEP = 1;
let made = 0;

/** Removes every directory the tests made. */
export const removeRoot = async (): Promise<void> => {
  await rm(root, { force: true, recursive: true });
};

/** A fresh directory under the tests' root. */
export const freshDir = async (name: string): Promise<string> => {
  made += STEP;
  const dir = join(root, `${name}-${String(made)}`);
  await mkdir(dir, { recursive: true });
  return dir;
};

/**
 * An empty OCI image layout, which oras reads and writes as it does a registry. It is a local
 * directory, so a request that fails would fail the same way again: each is made once.
 */
export const layout = async (): Promise<Registry> => {
  const dir = await freshDir("layout");
  return { flags: ["--oci-layout"], name: join(dir, "registry"), retry: { tries: 1 } };
};

/** A layer's archive and record as a planned build writes them, with fields changed as given. */
export const built = async (
  layer: LayerName,
  key: string,
  fields: Readonly<Record<string, unknown>> = {},
): Promise<LayerUpload> => {
  const dir = await freshDir("out");
  const archive = join(dir, archiveName(layer, key));
  await write(archive, `the files of ${layer}@${key} in ${dir}\n`);
  const identity = new CryptoHasher("sha256").update(dir).digest("hex");
  const planned = {
    archiveSha256: await sha256File(archive),
    components: [],
    environment: {},
    epoch: 0,
    flags: { cflags: [], cxxflags: [], env: {}, ldflags: [], rustflags: [] },
    identity,
    key,
    layer,
    planned: true,
    tools: {},
  };
  const record = Object.fromEntries([...Object.entries(planned), ...Object.entries(fields)]);
  const path = join(dir, recordName(layer, key));
  await write(path, JSON.stringify(record));
  return { archive, identity, record: path, tag: layerTag(layer, key, identity) };
};

/** The manifest at a tag (`:<tag>`) or digest (`@<digest>`) of a layout, as oras prints it. */
export const manifestText = async (registry: Registry, at: string): Promise<string> => {
  const text = await run(["oras", "manifest", "fetch", ...registry.flags, `${registry.name}${at}`]);
  return text;
};

/** The manifest at a tag or digest of a layout. */
export const manifestAt = async (registry: Registry, at: string): Promise<unknown> => {
  const parsed: unknown = JSON.parse(await manifestText(registry, at));
  return parsed;
};

/** A blob of a layout, by digest, parsed as JSON. */
const blobOf = async (registry: Registry, digest: string): Promise<unknown> => {
  const path = join(registry.name, "blobs", ...digest.split(":"));
  const parsed: unknown = JSON.parse(await file(path).text());
  return parsed;
};

/**
 * The artifact types of the referrers of a digest, read from the layout as the OCI image-layout
 * spec writes it: every manifest `index.json` lists, and of those the ones whose `subject` is the
 * digest.
 */
export const referrerTypes = async (registry: Registry, digest: string): Promise<string[]> => {
  const index: unknown = JSON.parse(await file(join(registry.name, "index.json")).text());
  const listed = itemsOf(fieldOf(index, "manifests")).map((entry) => textAt(entry, "digest"));
  const manifests = await Promise.all(
    listed.map(async (each) => {
      const manifest = await blobOf(registry, each);
      return manifest;
    }),
  );
  return manifests
    .filter((manifest) => textAt(fieldOf(manifest, "subject"), "digest") === digest)
    .map((manifest) => textAt(manifest, "artifactType"))
    .toSorted();
};

/** Pushes a manifest of a layer's type under a tag, its identity annotation as given. */
export const pushForged = async (
  registry: Registry,
  tag: string,
  identity: string,
): Promise<void> => {
  const dir = await freshDir("forged");
  await write(join(dir, "forged.tar.gz"), "forged\n");
  await run(
    [
      "oras",
      "push",
      ...registry.flags,
      "--artifact-type",
      MEDIA.layerArtifact,
      "--annotation",
      `dev.zganda.platform.identity=${identity}`,
      `${registry.name}:${tag}`,
      `forged.tar.gz:${MEDIA.layerBlob}`,
    ],
    { cwd: dir },
  );
};

/** One push at a time: oras does not lock an image layout against a second process. */
const ONE_AT_A_TIME = 1;

/** Pushes every layer of a variant and returns what its index lists of each. */
export const pushVariant = async (registry: Registry, variant: string): Promise<IndexedLayer[]> => {
  const each = layersOfVariant(variantById(variant));
  const layers = await mapInBatches(each, ONE_AT_A_TIME, async ({ key, layer }) => {
    const digest = await pushLayer(await built(layer, key), registry);
    const size = Buffer.byteLength(await manifestText(registry, `@${digest}`));
    return { digest, layer, size };
  });
  return layers;
};
