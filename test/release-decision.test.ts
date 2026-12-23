// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { ANNOTATIONS, MACOS, freshDir, layout, pushForged, removeRoot } from "./oci-support";
import { CryptoHasher, write } from "bun";
import { type Decided, type VariantInputs, decideOne, readDecision } from "../src/publish/variant";
import { type IndexedLayer, type Registry, layerTag, pushIndex, variantIndex } from "../src/oci";
import { afterAll, expect, test } from "bun:test";
import { expectRefusal, sumOf } from "./pins-support";
import type { Below } from "../src/below";
import { cp } from "node:fs/promises";
import { currentRun } from "../src/publish/current";
import { fetchManifest } from "../src/publish/ghcr";
import { join } from "node:path/posix";
import { layersOfVariant } from "../src/layers";
import { mapInBatches } from "../src/lib";
import { pushReproStatus } from "../src/publish/status";
import { variantById } from "../src/platform";

afterAll(removeRoot);

const START = 0;
const LAST = -1;
const ONE_AT_A_TIME = 1;
/** How much of an identity a layer's tag holds. */
const IN_TAG = 32;
const RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/7";
const FILES = ["passed", "sbom.cdx.json", "sbom.spdx.json"] as const;

/** The planned layers, each with an identity of its own, so that no two have the same digest. */
const PLANNED: readonly Below[] = layersOfVariant(variantById(MACOS)).map(({ key, layer }) => ({
  identity: new CryptoHasher("sha256").update(layer).digest("hex"),
  key,
  layer,
}));
const LAST_IDENTITY = PLANNED.map(({ identity }) => identity).at(LAST) ?? "";
const OTHER_IDENTITY = sumOf("2");

/** The planned layers, the last of them at another identity. */
const lastAt = (identity: string): Below[] => [
  ...PLANNED.slice(START, LAST),
  ...PLANNED.slice(LAST).map(({ key, layer }) => ({ identity, key, layer })),
];

/** Pushes layers one by one, and returns what an index lists of each. */
const push = async (registry: Registry, layers: readonly Below[]): Promise<IndexedLayer[]> => {
  const pushed = await mapInBatches(layers, ONE_AT_A_TIME, async ({ identity, key, layer }) => {
    const tag = layerTag(layer, key, identity);
    await pushForged(registry, tag, identity);
    const { digest, size } = await fetchManifest(registry, `:${tag}`);
    return { digest, layer, size };
  });
  return pushed;
};

/** The registry that holds the planned layers alone; a test that pushes more takes a copy. */
const STORED = await layout();
const LAYERS = await push(STORED, PLANNED);

const copied = async (): Promise<Registry> => {
  const registry = await layout();
  await cp(STORED.name, registry.name, { recursive: true });
  return registry;
};

/** A copy whose current release lists the stored layers, up to `end`. */
const released = async (end = LAYERS.length): Promise<Registry> => {
  const registry = await copied();
  const index = variantIndex(MACOS, LAYERS, ANNOTATIONS);
  const manifests = index.manifests.slice(START, end);
  await pushIndex(Object.assign(index, { manifests }), MACOS, registry);
  return registry;
};

/** Records that a cold rebuild did not reproduce the last planned layer. */
const holdLast = async (registry: Registry): Promise<void> => {
  const holds = PLANNED.slice(LAST).map(({ identity, key, layer }) => ({
    identity,
    key,
    layer,
    paths: ["lib/libexample.a"],
    run: RUN,
  }));
  await pushReproStatus({ at: "2026-12-16T05:17:00Z", holds, run: RUN }, registry);
};

/** What a variant that passed every step is decided from, its jobs having left these files. */
const inputs = async (files: readonly string[] = FILES): Promise<VariantInputs> => {
  const dir = await freshDir("jobs");
  await Promise.all(
    files.map(async (name) => {
      await write(join(dir, name), "{}\n");
    }),
  );
  return {
    annotations: ANNOTATIONS,
    layers: PLANNED,
    registry: STORED,
    sbom: dir,
    smoke: dir,
    variant: MACOS,
  };
};

/** A verifier that every attestation passes. */
const accept = async (): Promise<void> => {
  await Promise.resolve();
};

/** Decides that variant with something changed; every attestation verifies unless `verify` says. */
const decided = async (
  change: Readonly<Partial<VariantInputs>>,
  files: readonly string[] = FILES,
): Promise<Decided> => {
  const found = await decideOne(Object.assign(await inputs(files), { verify: accept }, change));
  return found;
};

test("a variant that passed every step is released as the very layers verified", async () => {
  const asked: string[] = [];
  const verify = async (ref: string): Promise<void> => {
    asked.push(ref);
    await Promise.resolve();
  };
  const { decision, index } = await decided({ verify });
  expect(decision.state).toBe("publish");
  expect(index).toEqual([variantIndex(MACOS, LAYERS, ANNOTATIONS)]);
  const refs = LAYERS.map(({ digest }) => `${STORED.name}@${digest}`);
  expect(asked.toSorted()).toEqual(refs.toSorted());
});

test.each([
  ["passed", "smoke test"],
  ["sbom.cdx.json", "SBOM"],
  ["sbom.spdx.json", "SBOM"],
])("a variant whose jobs left no %s is not released", async (missing, named) => {
  const left = FILES.filter((name) => name !== missing);
  const { decision } = await decided({}, left);
  expect(decision.state).toBe("failed");
  expect(decision.reason).toContain(named);
});

test("a variant with one layer whose attestation does not verify is not released", async () => {
  const digest = LAYERS.map((layer) => layer.digest).at(LAST) ?? "";
  const verify = async (ref: string): Promise<void> => {
    await Promise.resolve();
    if (ref === `${STORED.name}@${digest}`) {
      throw new Error("no attestation");
    }
  };
  const { decision } = await decided({ verify });
  expect(decision.state).toBe("failed");
  expect(decision.reason).toContain("attestation");
});

test("attestations are checked when no verifier is given", async () => {
  const { decision } = await decideOne(await inputs());
  expect(decision.state).toBe("failed");
  expect(decision.reason).toContain("attestation");
});

test.each([
  ["is not stored", OTHER_IDENTITY],
  [
    "shares its tag with one of another identity",
    `${LAST_IDENTITY.slice(START, IN_TAG)}${OTHER_IDENTITY.slice(IN_TAG)}`,
  ],
])("a variant with a planned layer that %s is not released", async (_why, identity) => {
  const { decision } = await decided({ layers: lastAt(identity) });
  expect(decision.state).toBe("failed");
  expect(decision.reason).toContain("build");
});

test("a variant with a layer that a cold rebuild holds is not released", async () => {
  const registry = await copied();
  await holdLast(registry);
  const { decision } = await decided({ registry });
  expect(decision.state).toBe("held");
  expect(decision.reason).toContain(RUN);
});

test("a variant whose current release is the planned layers is not released again", async () => {
  const { decision, index } = await decided({ registry: await released() });
  expect(decision.state).toBe("unchanged");
  expect(index).toEqual([]);
});

/** What `currentRun` prints for the layers, and the state of the decision it leaves. */
const current = async (registry: Registry, layers: readonly Below[]): Promise<string[]> => {
  const out = await freshDir("current");
  const printed = await currentRun({ layers, out, registry, variant: MACOS });
  const left = await readDecision(join(out, "decision.json"), MACOS);
  return [printed, ...left.map(({ state }) => state)];
};

test("a variant whose current release is the planned layers needs no smoke test", async () => {
  expect(await current(await released(), PLANNED)).toEqual(["current=true", "unchanged"]);
});

test("a variant that was never released needs its smoke test", async () => {
  expect(await current(STORED, PLANNED)).toEqual(["current=false"]);
});

test("a variant released with another build of a layer needs its smoke test", async () => {
  const registry = await released();
  const layers = lastAt(OTHER_IDENTITY);
  await push(registry, layers.slice(LAST));
  expect(await current(registry, layers)).toEqual(["current=false"]);
});

test("a variant released before a planned layer existed needs its smoke test", async () => {
  const registry = await released(LAST);
  expect(await current(registry, lastAt(OTHER_IDENTITY))).toEqual(["current=false"]);
});

test("a released variant with a layer that a cold rebuild holds needs its smoke test", async () => {
  const registry = await released();
  await holdLast(registry);
  expect(await current(registry, PLANNED)).toEqual(["current=false"]);
});

test.each([
  ["another variant's decision", "publish", "macos-arm64-debug"],
  ["a state no decision has", "published", MACOS],
])("%s is refused", async (_what, state, variant) => {
  const path = join(await freshDir("decision"), "decision.json");
  await write(path, JSON.stringify({ state, variant }));
  await expectRefusal(readDecision(path, MACOS), [path]);
});
