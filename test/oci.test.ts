// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { ANNOTATIONS, LINUX, MACOS } from "./oci-support";
import {
  type IndexedLayer,
  KEY_ANNOTATION,
  LAYER_ANNOTATION,
  MEDIA,
  REPO,
  SIGNER_WORKFLOW,
  SOURCE_REF,
  VARIANT_ANNOTATION,
  datedTag,
  layerTag,
  variantIndex,
  verifyAttestation,
} from "../src/oci";
import { expect, test } from "bun:test";
import { expectRefusal, sumOf } from "./pins-support";
import { CommandFailedError } from "../src/lib";
import { layersOfVariant } from "../src/layers";
import { variantById } from "../src/platform";

const DIGEST = `sha256:${sumOf("a")}`;
const AB = "ab";
const HALF_IDENTITY = 32;
const ONE = 1;

/** Waits for nothing: what matters is whether a step is tried again, not how long it waits. */
const noWait = async (): Promise<void> => {
  await Promise.resolve();
};

/** A command runner whose command always fails. */
const failing = async (): Promise<string> => {
  await Promise.resolve();
  throw new Error("no attestations found");
};

/** What a function throws, as a rejected promise. */
const refusedBy = async (step: () => unknown): Promise<unknown> => {
  await Promise.resolve();
  return step();
};

test("a layer's tag holds its layer, its key and the first half of its identity", () => {
  expect(layerTag("qt-base", LINUX, AB.repeat(HALF_IDENTITY))).toBe(
    `layer-qt-base-${LINUX}-${AB.repeat(HALF_IDENTITY / AB.length)}`,
  );
});

test("a layer's tag refuses an identity that is not 64 hexadecimal digits", async () => {
  await expectRefusal(
    refusedBy(() => layerTag("base", LINUX, AB)),
    ["`ab`"],
  );
});

test("a layer's tag refuses a key the layer is not built for, naming the keys it has", async () => {
  await expectRefusal(
    refusedBy(() => layerTag("toolchain", LINUX, sumOf("a"))),
    [LINUX, "toolchain", "linux-arm64"],
  );
});

test("a dated tag names the variant, the day in UTC and the run", async () => {
  expect(datedTag(LINUX, "2026-12-16T23:59:00-05:00", "123456")).toBe(`${LINUX}-20261217-123456`);
  await expectRefusal(
    refusedBy(() => datedTag(LINUX, "2026-12-16T23:59:00Z", "a/b")),
    ["a/b"],
  );
  await expectRefusal(
    refusedBy(() => datedTag(LINUX, "last night", "1")),
    ["last night"],
  );
});

/** Every layer of a variant with a made-up digest and size, listed in reverse build order. */
const reversedLayers = (variant: string): IndexedLayer[] =>
  layersOfVariant(variantById(variant))
    .map(({ layer }, index) => ({ digest: DIGEST, layer, size: index + DIGEST.length }))
    .toReversed();

test("a variant's index is an OCI image index of the variant, annotated", () => {
  expect(variantIndex(LINUX, reversedLayers(LINUX), ANNOTATIONS)).toMatchObject({
    annotations: Object.fromEntries([...Object.entries(ANNOTATIONS), [VARIANT_ANNOTATION, LINUX]]),
    artifactType: MEDIA.variantIndex,
    mediaType: "application/vnd.oci.image.index.v1+json",
    schemaVersion: 2,
  });
});

test("a variant's index lists every layer of the variant in build order, typed", () => {
  const { manifests } = variantIndex(LINUX, reversedLayers(LINUX), ANNOTATIONS);
  const expected = layersOfVariant(variantById(LINUX));
  const layers = manifests.map((entry) => entry.annotations[LAYER_ANNOTATION]);
  expect(layers).toEqual(expected.map((entry) => entry.layer));
  const shared = ["toolchain", "qt-tools-base", "qt-tools-rest", "fonts", "dictionaries"];
  expect(shared.filter((layer) => !layers.includes(layer))).toEqual([]);
  expect(manifests.map((entry) => entry.annotations[KEY_ANNOTATION])).toEqual(
    expected.map((entry) => entry.key),
  );
  expect(new Set(manifests.map((entry) => entry.artifactType))).toEqual(
    new Set([MEDIA.layerArtifact]),
  );
  expect(new Set(manifests.map((entry) => entry.mediaType))).toEqual(
    new Set(["application/vnd.oci.image.manifest.v1+json"]),
  );
});

test("a variant's index refuses a missing layer, naming it", async () => {
  const layers = reversedLayers(LINUX).filter((entry) => entry.layer !== "dictionaries");
  await expectRefusal(
    refusedBy(() => variantIndex(LINUX, layers, ANNOTATIONS)),
    ["dictionaries is missing"],
  );
});

test("a variant's index refuses a layer the variant is not made of, naming it", async () => {
  const layers: IndexedLayer[] = [
    ...reversedLayers(MACOS),
    { digest: DIGEST, layer: "dictionaries", size: DIGEST.length },
  ];
  await expectRefusal(
    refusedBy(() => variantIndex(MACOS, layers, ANNOTATIONS)),
    [`dictionaries is not a layer of ${MACOS}`],
  );
});

test("a variant's index refuses an annotation that is missing, naming it", async () => {
  const partial = {
    "org.opencontainers.image.created": ANNOTATIONS["org.opencontainers.image.created"],
    "org.opencontainers.image.source": ANNOTATIONS["org.opencontainers.image.source"],
  };
  await expectRefusal(
    refusedBy(() => variantIndex(LINUX, reversedLayers(LINUX), partial)),
    ["org.opencontainers.image.revision"],
  );
});

/** A command runner that records each command and succeeds, and the commands it ran. */
const recorder = (): {
  readonly commands: (readonly string[])[];
  readonly run: (cmd: readonly string[]) => Promise<string>;
} => {
  const commands: (readonly string[])[] = [];
  const run = async (cmd: readonly string[]): Promise<string> => {
    commands.push(cmd);
    await Promise.resolve();
    return "";
  };
  return { commands, run };
};

test("an attestation is verified against the nightly workflow of this repository", async () => {
  const { commands, run } = recorder();
  const ref = `${REPO}@${DIGEST}`;
  await verifyAttestation(ref, { run });
  expect(commands).toHaveLength(ONE);
  expect(commands.flat()).toContain(`oci://${ref}`);
  const line = commands.flat().join(" ");
  expect(line).toContain(`--signer-workflow ${SIGNER_WORKFLOW}`);
  expect(line).toContain(`--source-ref ${SOURCE_REF}`);
  expect(commands.flat()).toContain("--deny-self-hosted-runners");
});

test("an attestation that does not verify is refused, naming the artefact", async () => {
  const ref = `${REPO}@${DIGEST}`;
  await expectRefusal(verifyAttestation(ref, { run: failing }), [ref, SIGNER_WORKFLOW]);
});

test("a verification whose command fails is tried again, and one that cannot start is not", async () => {
  const ref = `${REPO}@${DIGEST}`;
  const tried: string[] = [];
  const flaky = async (): Promise<string> => {
    tried.push("verify");
    await Promise.resolve();
    if (tried.length === ONE) {
      throw new CommandFailedError(
        "`gh attestation verify` failed (exit 1): read its output above",
      );
    }
    return "";
  };
  await verifyAttestation(ref, { retry: { sleep: noWait }, run: flaky });
  expect(tried).toEqual(["verify", "verify"]);
  tried.length = 0;
  const missing = async (): Promise<string> => {
    tried.push("verify");
    await Promise.resolve();
    throw new Error("could not start `gh`");
  };
  await expectRefusal(verifyAttestation(ref, { retry: { sleep: noWait }, run: missing }), [ref]);
  expect(tried).toEqual(["verify"]);
});

test("an artefact outside the platform's repository is refused before anything runs", async () => {
  const { commands, run } = recorder();
  const ref = `ghcr.io/someone-else/platform@${DIGEST}`;
  await expectRefusal(verifyAttestation(ref, { run }), [ref, REPO]);
  expect(commands).toEqual([]);
});
