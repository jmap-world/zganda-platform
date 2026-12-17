// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  ANNOTATIONS,
  MACOS,
  built,
  freshDir,
  layout,
  manifestAt,
  pushVariant,
  removeRoot,
} from "./oci-support";
import {
  MEDIA,
  type Registry,
  VARIANT_ANNOTATION,
  pushIndex,
  pushLayer,
  variantIndex,
} from "../src/oci";
import { RefusalError, run, sha256File } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { fieldOf, itemsOf, textAt } from "../src/sbom/json";
import { file, write } from "bun";
import { expectRefusal } from "./pins-support";
import { join } from "node:path/posix";
import { moveVariantTag } from "../src/publish/release";

afterAll(removeRoot);

const OTHER_VARIANT = "macos-arm64-debug";

/** A verifier that passes every attestation, and the references it was asked about. */
const verifier = (): {
  readonly asked: string[];
  readonly verify: (ref: string) => Promise<void>;
} => {
  const asked: string[] = [];
  const verify = async (ref: string): Promise<void> => {
    asked.push(ref);
    await Promise.resolve();
  };
  return { asked, verify };
};

/** Whether a tag exists in a layout, as the OCI image-layout spec records it in `index.json`. */
const tagged = async (registry: Registry, tag: string): Promise<boolean> => {
  const index: unknown = JSON.parse(await file(join(registry.name, "index.json")).text());
  return itemsOf(fieldOf(index, "manifests")).some(
    (entry) => textAt(fieldOf(entry, "annotations"), "org.opencontainers.image.ref.name") === tag,
  );
};

/** A layout holding the macOS release variant's layers and its index, and the index's digest. */
const withIndex = async (): Promise<{ readonly registry: Registry; readonly digest: string }> => {
  const registry = await layout();
  const index = variantIndex(MACOS, await pushVariant(registry, MACOS), ANNOTATIONS);
  const digest = await pushIndex(index, "dated", registry);
  return { digest, registry };
};

test("a variant's tag moves to its index once the index's attestation verifies", async () => {
  const { digest, registry } = await withIndex();
  const { asked, verify } = verifier();
  await moveVariantTag(digest, MACOS, { registry, verify });
  expect(asked).toEqual([`${registry.name}@${digest}`]);
  expect(await manifestAt(registry, `:${MACOS}`)).toEqual(await manifestAt(registry, `@${digest}`));
});

/**
 * Pushes a layer's manifest that names the macOS release variant as an index does, and returns
 * its digest: an artefact of the wrong type, whatever its annotations say.
 */
const pushNamingVariant = async (registry: Registry): Promise<string> => {
  const dir = await freshDir("naming");
  await write(join(dir, "layer.tar.gz"), "a layer\n");
  const manifest = join(dir, "manifest.json");
  await run(
    [
      "oras",
      "push",
      ...registry.flags,
      "--artifact-type",
      MEDIA.layerArtifact,
      "--annotation",
      `${VARIANT_ANNOTATION}=${MACOS}`,
      "--export-manifest",
      manifest,
      `${registry.name}:naming`,
      `layer.tar.gz:${MEDIA.layerBlob}`,
    ],
    { cwd: dir },
  );
  return `sha256:${await sha256File(manifest)}`;
};

test("a variant's tag never moves to an artefact that is not a variant's index", async () => {
  const registry = await layout();
  const { asked, verify } = verifier();
  const naming = await pushNamingVariant(registry);
  await expectRefusal(moveVariantTag(naming, MACOS, { registry, verify }), [naming, MACOS]);
  const layer = await pushLayer(await built("fonts", "all"), registry);
  await expectRefusal(moveVariantTag(layer, MACOS, { registry, verify }), [layer, MACOS]);
  expect(asked).toEqual([]);
  expect(await tagged(registry, MACOS)).toBe(false);
});

test("a variant's tag never moves to another variant's index", async () => {
  const { digest, registry } = await withIndex();
  const { asked, verify } = verifier();
  await expectRefusal(moveVariantTag(digest, OTHER_VARIANT, { registry, verify }), [
    digest,
    OTHER_VARIANT,
  ]);
  expect(asked).toEqual([]);
  expect(await tagged(registry, OTHER_VARIANT)).toBe(false);
});

test("a variant's tag stays where it is when the index's attestation does not verify", async () => {
  const { digest, registry } = await withIndex();
  const refused = new RefusalError("no attestation verifies");
  const verify = async (): Promise<void> => {
    await Promise.reject(refused);
  };
  const failed = await moveVariantTag(digest, MACOS, { registry, verify }).catch(
    (error: unknown) => error,
  );
  expect(failed).toBe(refused);
  expect(await tagged(registry, MACOS)).toBe(false);
});
