// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  ANNOTATIONS,
  MACOS,
  WINDOWS,
  built,
  freshDir,
  layout,
  manifestAt,
  pushForged,
  pushVariant,
  referrerTypes,
  removeRoot,
} from "./oci-support";
import {
  IDENTITY_ANNOTATION,
  MEDIA,
  attach,
  datedTag,
  layerTag,
  moveTag,
  publishedIdentities,
  pushIndex,
  pushLayer,
  variantIndex,
} from "../src/oci";
import { afterAll, expect, test } from "bun:test";
import { expectRefusal, sumOf } from "./pins-support";
import { archiveName } from "../src/build-inputs";
import { join } from "node:path/posix";
import { write } from "bun";

afterAll(removeRoot);

/** The fixed time an attached file's manifest gives as its creation. */
const CREATED_AT = ANNOTATIONS["org.opencontainers.image.created"];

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

test("a pushed layer carries its type, its identity and its archive's name", async () => {
  const registry = await layout();
  const layer = await built("base", WINDOWS);
  const digest = await pushLayer(layer, registry);
  const manifest = await manifestAt(registry, `@${digest}`);
  expect(manifest).toMatchObject({
    annotations: { [IDENTITY_ANNOTATION]: layer.identity },
    artifactType: MEDIA.layerArtifact,
    layers: [
      {
        annotations: { "org.opencontainers.image.title": archiveName("base", WINDOWS) },
        mediaType: MEDIA.layerBlob,
      },
    ],
  });
  expect(await manifestAt(registry, `:${layer.tag}`)).toEqual(manifest);
});

test("a layer pushed again has the same digest", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  expect(await pushLayer(layer, registry)).toBe(await pushLayer(layer, registry));
});

test("a pushed layer has its record attached as a referrer", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  expect(await referrerTypes(registry, digest)).toEqual([MEDIA.record]);
});

test("a file attached again is the same referrer, so a retried attach adds none", async () => {
  const registry = await layout();
  const index = variantIndex(MACOS, await pushVariant(registry, MACOS), ANNOTATIONS);
  const digest = await pushIndex(index, MACOS, registry);
  const path = join(await freshDir("sbom-again"), "sbom.spdx.json");
  await write(path, "{}\n");
  const attachment = { created: CREATED_AT, mediaType: MEDIA.spdx, path, subject: digest };
  const referrer = await attach(attachment, registry);
  expect(await manifestAt(registry, `@${referrer}`)).toMatchObject({
    annotations: { "org.opencontainers.image.created": CREATED_AT },
  });
  expect(await attach(attachment, registry)).toBe(referrer);
  expect(await referrerTypes(registry, digest)).toEqual([MEDIA.spdx]);
});

test("a layer whose record lacks the planned build's marker is never pushed", async () => {
  const registry = await layout();
  const layer = await built("base", WINDOWS, { planned: false });
  await expectRefusal(pushLayer(layer, registry), ["planned", "--identity"]);
});

test("a layer whose archive is not the one its record names is never pushed", async () => {
  const registry = await layout();
  const layer = await built("base", WINDOWS, { archiveSha256: sumOf("c") });
  await expectRefusal(pushLayer(layer, registry), [sumOf("c")]);
});

test("a layer is pushed only under its own identity and tag", async () => {
  const registry = await layout();
  const layer = await built("base", WINDOWS);
  const identity = sumOf("d");
  await expectRefusal(
    pushLayer({ archive: layer.archive, identity, record: layer.record, tag: layer.tag }, registry),
    [identity, layer.identity],
  );
  const tag = layerTag("base", WINDOWS, sumOf("e"));
  await expectRefusal(
    pushLayer(
      { archive: layer.archive, identity: layer.identity, record: layer.record, tag },
      registry,
    ),
    [tag, layer.tag],
  );
});

test("published identities hold only verified layers, each with its full identity", async () => {
  const registry = await layout();
  const [kept, refused] = await Promise.all([built("base", WINDOWS), built("icu", WINDOWS)]);
  const keptDigest = await pushLayer(kept, registry);
  const refusedDigest = await pushLayer(refused, registry);
  const asked: string[] = [];
  const verify = async (ref: string): Promise<void> => {
    asked.push(ref);
    await Promise.resolve();
    if (ref.endsWith(refusedDigest)) {
      throw new Error("no attestation");
    }
  };
  const found = await publishedIdentities({ registry, verify });
  expect([...found]).toEqual([`base@${WINDOWS}#${kept.identity}`]);
  expect(asked.toSorted()).toEqual(
    [`${registry.name}@${keptDigest}`, `${registry.name}@${refusedDigest}`].toSorted(),
  );
});

test("published identities read only the layers wanted, when they are named", async () => {
  const registry = await layout();
  const [wanted, other] = await Promise.all([built("base", WINDOWS), built("media", WINDOWS)]);
  await pushLayer(wanted, registry);
  await pushLayer(other, registry);
  const { asked, verify } = verifier();
  const found = await publishedIdentities({
    registry,
    verify,
    wanted: new Map([
      [`base@${WINDOWS}`, wanted.identity],
      [`media@${WINDOWS}`, sumOf("f")],
    ]),
  });
  expect([...found]).toEqual([`base@${WINDOWS}#${wanted.identity}`]);
  expect(asked).toHaveLength(found.size);
});

test("published identities skip a layer whose identity annotation disagrees with its tag", async () => {
  const registry = await layout();
  const layer = await built("base", WINDOWS);
  await pushForged(registry, layer.tag, sumOf("9"));
  const { asked, verify } = verifier();
  expect(await publishedIdentities({ registry, verify })).toEqual(new Set());
  expect(asked).toEqual([]);
});

test("a variant's index is pushed under its dated tag, and its moving tag follows", async () => {
  const registry = await layout();
  const index = variantIndex(MACOS, await pushVariant(registry, MACOS), ANNOTATIONS);
  const dated = datedTag(MACOS, ANNOTATIONS["org.opencontainers.image.created"], "7");
  const digest = await pushIndex(index, dated, registry);
  await moveTag(digest, MACOS, registry);
  expect(await manifestAt(registry, `@${digest}`)).toEqual(index);
  expect(await manifestAt(registry, `:${dated}`)).toEqual(index);
  expect(await manifestAt(registry, `:${MACOS}`)).toEqual(index);
});

test("an SBOM is attached to a variant's index as a referrer of its type", async () => {
  const registry = await layout();
  const index = variantIndex(MACOS, await pushVariant(registry, MACOS), ANNOTATIONS);
  const digest = await pushIndex(index, MACOS, registry);
  const path = join(await freshDir("sbom"), "sbom.spdx.json");
  await write(path, "{}\n");
  await attach({ created: CREATED_AT, mediaType: MEDIA.spdx, path, subject: digest }, registry);
  expect(await referrerTypes(registry, digest)).toEqual([MEDIA.spdx]);
});
