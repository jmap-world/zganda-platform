// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Hold,
  type StoredLayer,
  type VariantResult,
  decideVariant,
  isReleased,
} from "../src/publish";
import { expect, test } from "bun:test";

const VARIANT = "windows-arm64-release-armv8.2-a";
const OTHER = "windows-arm64-debug";
const DIGEST_LENGTH = 64;
const RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/7";

/** A digest made of one repeated hexadecimal digit. */
const digest = (digit: string): string => `sha256:${digit.repeat(DIGEST_LENGTH)}`;
/** An identity made of one repeated hexadecimal digit. */
const identity = (digit: string): string => digit.repeat(DIGEST_LENGTH);

const BASE: StoredLayer = {
  digest: digest("a"),
  identity: identity("1"),
  key: VARIANT,
  layer: "base",
};
const QT_BASE: StoredLayer = {
  digest: digest("b"),
  identity: identity("2"),
  key: VARIANT,
  layer: "qt-base",
};

/** A variant that passed every step, with layers that differ from its current index's. */
const passed = (change: Partial<VariantResult> = {}): VariantResult => {
  const result: VariantResult = {
    attested: true,
    built: true,
    layers: [BASE, QT_BASE],
    sbom: true,
    smoke: true,
    variant: VARIANT,
  };
  return Object.assign(result, change);
};

const OLD = [digest("a"), digest("c")];
const NO_RESULTS: readonly VariantResult[] = [];
/** What a variant that has never been published has as its current index. */
const NEVER: readonly (readonly string[])[] = [];
const [NO_RESULT] = NO_RESULTS;
const [NO_INDEX] = NEVER;
const SAME = [digest("a"), digest("b")];

/** A hold of `qt-base` of a key at an identity. */
const hold = (key: string, at: string): Hold => ({
  identity: at,
  key,
  layer: "qt-base",
  paths: ["lib/libQt6Core.a"],
  run: RUN,
});

test("a variant that passed every step and changed is published", () => {
  expect(decideVariant(VARIANT, passed(), { current: OLD, holds: [] }).state).toBe("publish");
});

test("a variant whose layers are those of its current index is unchanged", () => {
  expect(decideVariant(VARIANT, passed(), { current: SAME, holds: [] }).state).toBe("unchanged");
});

test("a variant with no current index is published", () => {
  expect(decideVariant(VARIANT, passed(), { current: NO_INDEX, holds: [] }).state).toBe("publish");
});

test.each([
  ["built", "build"],
  ["smoke", "smoke test"],
  ["sbom", "SBOM"],
  ["attested", "attestation"],
] as const)("a variant whose %s is false fails, naming the step", (step, named) => {
  const decision = decideVariant(VARIANT, passed({ [step]: false }), { current: OLD, holds: [] });
  expect(decision.state).toBe("failed");
  expect(decision.reason).toContain(named);
});

test("a variant with no result fails", () => {
  expect(decideVariant(VARIANT, NO_RESULT, { current: OLD, holds: [] })).toEqual({
    reason: "it has no result",
    state: "failed",
  });
});

test("a hold on one of the variant's layers at its identity holds it, naming the layer and run", () => {
  const decision = decideVariant(VARIANT, passed(), {
    current: OLD,
    holds: [hold(VARIANT, QT_BASE.identity)],
  });
  expect(decision.state).toBe("held");
  expect(decision.reason).toContain(`qt-base@${VARIANT}`);
  expect(decision.reason).toContain(RUN);
});

test("a hold that is also unchanged is still held", () => {
  expect(
    decideVariant(VARIANT, passed(), { current: SAME, holds: [hold(VARIANT, QT_BASE.identity)] })
      .state,
  ).toBe("held");
});

test("a hold on the same layer at another identity is ignored", () => {
  const elsewhere = hold(VARIANT, identity("9"));
  expect(decideVariant(VARIANT, passed(), { current: OLD, holds: [elsewhere] }).state).toBe(
    "publish",
  );
});

test("a hold on another variant's key is ignored", () => {
  expect(
    decideVariant(VARIANT, passed(), { current: OLD, holds: [hold(OTHER, QT_BASE.identity)] })
      .state,
  ).toBe("publish");
});

/** The variant's two planned layers, as GHCR holds them. */
const BOTH = { layers: [BASE, QT_BASE], planned: 2 };

test("a variant whose current release is its planned layers is released already", () => {
  expect(isReleased(VARIANT, BOTH, { current: SAME, holds: [] })).toBe(true);
});

test.each([
  ["its layers changed", BOTH, OLD],
  ["it was never released", BOTH, NO_INDEX],
  ["a planned layer is not stored", { layers: [BASE], planned: 2 }, SAME],
] as const)(
  "a variant is not released already when %s",
  (
    _why: string,
    found: Readonly<{ layers: readonly StoredLayer[]; planned: number }>,
    current: readonly string[] | undefined,
  ) => {
    expect(isReleased(VARIANT, found, { current, holds: [] })).toBe(false);
  },
);

test("a variant whose released layer a cold rebuild holds is not released already", () => {
  expect(
    isReleased(VARIANT, BOTH, { current: SAME, holds: [hold(VARIANT, QT_BASE.identity)] }),
  ).toBe(false);
});
