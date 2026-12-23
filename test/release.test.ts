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
  IDENTITY_ANNOTATION,
  type IndexedLayer,
  KEY_ANNOTATION,
  LAYER_ANNOTATION,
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
import { pushReproStatus } from "../src/publish/status";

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

/** The runs of a variant, oldest first: the second is the one `ANNOTATIONS` names. */
const [OLDER, NEWER] = ["20000000001", "20000000002"] as const;

/**
 * Pushes the index a run makes of the layers, dated later the older its run, as when the decision
 * of an old run is taken again, and returns its digest.
 */
const pushIndexOf = async (
  registry: Registry,
  layers: readonly IndexedLayer[],
  runId: string,
): Promise<string> => {
  const annotations = Object.assign(globalThis.structuredClone(ANNOTATIONS), {
    "dev.zganda.platform.run": runId,
  });
  if (runId === OLDER) {
    annotations["org.opencontainers.image.created"] = "2026-12-18T05:17:00Z";
  }
  const digest = await pushIndex(
    variantIndex(MACOS, layers, annotations),
    `run-${runId}`,
    registry,
  );
  return digest;
};

test("an old run's release, run again, never replaces the release of a later run", async () => {
  const registry = await layout();
  const { verify } = verifier();
  const layers = await pushVariant(registry, MACOS);
  const older = await pushIndexOf(registry, layers, OLDER);
  const newer = await pushIndexOf(registry, layers, NEWER);
  await moveVariantTag(older, MACOS, { registry, verify });
  await moveVariantTag(newer, MACOS, { registry, verify });
  await expectRefusal(moveVariantTag(older, MACOS, { registry, verify }), [OLDER, NEWER]);
  expect(await manifestAt(registry, `:${MACOS}`)).toEqual(await manifestAt(registry, `@${newer}`));
  await moveVariantTag(newer, MACOS, { registry, verify });
});

test("a release replaces one made before indexes named their run", async () => {
  const { digest, registry } = await withIndex();
  const index = variantIndex(MACOS, await pushVariant(registry, MACOS), ANNOTATIONS);
  const unnamed = Object.assign(index, { annotations: {} });
  await pushIndex(unnamed, MACOS, registry);
  await moveVariantTag(digest, MACOS, { registry, verify: verifier().verify });
  expect(await manifestAt(registry, `:${MACOS}`)).toEqual(await manifestAt(registry, `@${digest}`));
});

test("a variant is not released with a layer held since its release was decided", async () => {
  const { digest, registry } = await withIndex();
  const [entry] = itemsOf(fieldOf(await manifestAt(registry, `@${digest}`), "manifests"));
  const layer = await manifestAt(registry, `@${textAt(entry, "digest")}`);
  const hold = {
    identity: textAt(fieldOf(layer, "annotations"), IDENTITY_ANNOTATION),
    key: textAt(fieldOf(entry, "annotations"), KEY_ANNOTATION),
    layer: textAt(fieldOf(entry, "annotations"), LAYER_ANNOTATION),
    paths: ["lib/libexample.a"],
    run: "https://github.com/jmap-world/zganda-platform/actions/runs/7",
  };
  await pushReproStatus({ at: "2026-12-16T05:17:00Z", holds: [hold], run: hold.run }, registry);
  const moving = moveVariantTag(digest, MACOS, { registry, verify: verifier().verify });
  await expectRefusal(moving, [hold.identity, hold.run]);
  expect(await tagged(registry, MACOS)).toBe(false);
});
