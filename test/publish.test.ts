// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type VariantResult, decidePublish } from "../src/publish";
import { expect, test } from "bun:test";
import type { BlockedPlatform } from "../src/blocked";
import { VARIANTS } from "../src/platform";

const ALL = VARIANTS.map((variant) => variant.id);
const DIGEST_LENGTH = 64;
const ONE = 1;

/** A digest made of one repeated hexadecimal digit. */
const digest = (digit: string): string => `sha256:${digit.repeat(DIGEST_LENGTH)}`;

/** A variant that passed every step, with layers that differ from the current index's. */
const passed = (variant: string): VariantResult => ({
  attested: true,
  built: true,
  layers: [digest("a"), digest("b")],
  sbom: true,
  smoke: true,
  variant,
});

/** Every variant given, each passed, with `change` made to the one named. */
const passedBut = (
  variants: readonly string[],
  variant: string,
  change: Partial<VariantResult>,
): VariantResult[] =>
  variants.map((id) => {
    if (id === variant) {
      return Object.assign(passed(id), change);
    }
    return passed(id);
  });

const ALL_PASSED = ALL.map((id) => passed(id));
/** The current index of every variant: other layers than those `passed` gives. */
const OLD: Readonly<Map<string, readonly string[]>> = new Map(
  ALL.map((variant) => [variant, [digest("a"), digest("c")]]),
);
const NONE_BLOCKED: BlockedPlatform[] = [];
const WINDOWS_ARM64_BLOCKED: BlockedPlatform[] = [
  { component: "qtpdf", platform: "windows-arm64", reason: "the build fails", since: "2026-12-10" },
];
const LINUX_ARM64_RELEASE = "linux-arm64-release-armv8-a";
const WINDOWS_ARM64 = VARIANTS.filter((variant) => variant.platform === "windows-arm64").map(
  (variant) => variant.id,
);
const ELSEWHERE = ALL.filter((variant) => !WINDOWS_ARM64.includes(variant));

test("every variant is published when every one passed and changed", () => {
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: OLD,
    reproHold: false,
    results: ALL_PASSED,
  });
  expect(decision.publish.toSorted()).toEqual(ALL.toSorted());
  expect(decision.hold).toEqual([]);
  expect(decision.unchanged).toEqual([]);
});

test("a variant that has no current index is published", () => {
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: new Map(),
    reproHold: false,
    results: ALL_PASSED,
  });
  expect(decision.publish.toSorted()).toEqual(ALL.toSorted());
});

test.each([
  ["smoke", "smoke test"],
  ["sbom", "SBOM"],
  ["attested", "attestation"],
  ["built", "build"],
] as const)("every variant is held when one's %s is false", (field, said) => {
  const results = passedBut(ALL, LINUX_ARM64_RELEASE, { [field]: false });
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: OLD,
    reproHold: false,
    results,
  });
  expect(decision.publish).toEqual([]);
  expect(decision.unchanged).toEqual([]);
  expect(decision.hold.toSorted()).toEqual(ALL.toSorted());
  expect(decision.reason).toContain(LINUX_ARM64_RELEASE);
  expect(decision.reason).toContain(said);
});

test("a blocked platform is left out and the rest is published", () => {
  const decision = decidePublish({
    blocked: WINDOWS_ARM64_BLOCKED,
    current: OLD,
    reproHold: false,
    results: ELSEWHERE.map((id) => passed(id)),
  });
  expect(decision.publish.toSorted()).toEqual(ELSEWHERE.toSorted());
  expect(decision.publish).toHaveLength(ALL.length - WINDOWS_ARM64.length);
  expect(decision.hold).toEqual([]);
  expect(decision.reason).toContain("windows-arm64");
  expect(decision.reason).toContain("qtpdf");
});

test("a blocked platform and a failure elsewhere hold everything", () => {
  const decision = decidePublish({
    blocked: WINDOWS_ARM64_BLOCKED,
    current: OLD,
    reproHold: false,
    results: passedBut(ELSEWHERE, LINUX_ARM64_RELEASE, { smoke: false }),
  });
  expect(decision.publish).toEqual([]);
  expect(decision.hold.toSorted()).toEqual(ELSEWHERE.toSorted());
});

test("an unblocked variant with no result holds everything", () => {
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: OLD,
    reproHold: false,
    results: ALL_PASSED.filter((result) => result.variant !== LINUX_ARM64_RELEASE),
  });
  expect(decision.publish).toEqual([]);
  expect(decision.reason).toContain(LINUX_ARM64_RELEASE);
});

test("the cold rebuild's hold holds every variant", () => {
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: OLD,
    reproHold: true,
    results: ALL_PASSED,
  });
  expect(decision.publish).toEqual([]);
  expect(decision.hold.toSorted()).toEqual(ALL.toSorted());
  expect(decision.reason).toContain("cold rebuild");
});

test("nothing is published and nothing held when no variant changed", () => {
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current: new Map(ALL_PASSED.map((result) => [result.variant, result.layers])),
    reproHold: false,
    results: ALL_PASSED,
  });
  expect(decision.publish).toEqual([]);
  expect(decision.hold).toEqual([]);
  expect(decision.unchanged.toSorted()).toEqual(ALL.toSorted());
  expect(decision.reason).toContain("nothing changed");
});

test("only the variants that changed are published", () => {
  const current = new Map([
    ...OLD,
    [LINUX_ARM64_RELEASE, passed(LINUX_ARM64_RELEASE).layers] as const,
  ]);
  const decision = decidePublish({
    blocked: NONE_BLOCKED,
    current,
    reproHold: false,
    results: ALL_PASSED,
  });
  expect(decision.unchanged).toEqual([LINUX_ARM64_RELEASE]);
  expect(decision.publish).toHaveLength(ALL.length - ONE);
});
