// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type PlatformId, VARIANTS } from "../src/platform";
import { STALL_HOURS, platformStall, variantStall } from "../src/publish/stall";
import {
  type VariantStatus,
  outcomeOf,
  pushVariantStatus,
  readVariantStatuses,
  variantRecord,
} from "../src/publish/status";
import { afterAll, expect, test } from "bun:test";
import { layout, removeRoot } from "./oci-support";
import type { VariantDecision } from "../src/publish";

afterAll(removeRoot);

const RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/1";
const LATER_RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/2";
const NOW = new Date("2026-12-17T12:00:00Z");
const MS_PER_HOUR = 3_600_000;
const ONE = 1;
const VARIANT = "windows-arm64-release-armv8.2-a";
const ALL = VARIANTS.map((variant) => variant.id);
const ALL_PLATFORMS = Object.values(PLATFORMS).map((platform) => platform.id);
const OTHER = "macos-arm64-debug";

/** The time `hours` before now, as RFC 3339. */
const ago = (hours: number): string => new Date(NOW.getTime() - hours * MS_PER_HOUR).toISOString();

/** A variant's record that last passed `hours` ago. */
const passedAgo = (variant: string, hours: number): VariantStatus => ({
  at: ago(hours),
  passed: ago(hours),
  reason: "its layers changed",
  run: RUN,
  state: "published",
  variant,
});

/** Every variant's record, each passed an hour ago, but `variant`'s, which is as given. */
const allBut = (variant: string, records: readonly VariantStatus[]): VariantStatus[] => [
  ...ALL.filter((id) => id !== variant).map((id) => passedAgo(id, ONE)),
  ...records,
];

test("no variant stalls when each passed 35 hours ago", () => {
  expect(
    variantStall(
      ALL.map((id) => passedAgo(id, STALL_HOURS - ONE)),
      NOW,
    ),
  ).toEqual([]);
});

test("every variant without a record is named", () => {
  const lines = variantStall([], NOW);
  expect(lines).toHaveLength(ALL.length);
  for (const id of ALL) {
    expect(lines.some((line) => line.includes(id))).toBe(true);
  }
});

test("a variant that passed more than 36 hours ago is named, with its last run", () => {
  const lines = variantStall(allBut(VARIANT, [passedAgo(VARIANT, STALL_HOURS + ONE)]), NOW);
  expect(lines).toHaveLength(ONE);
  expect(lines.join("")).toContain(VARIANT);
  expect(lines.join("")).toContain(RUN);
});

test("a variant that has never passed is named, however recent its record", () => {
  const failed: VariantStatus = {
    at: ago(ONE),
    reason: "the smoke test did not pass",
    run: RUN,
    state: "failed",
    variant: VARIANT,
  };
  const lines = variantStall(allBut(VARIANT, [failed]), NOW);
  expect(lines).toHaveLength(ONE);
  expect(lines.join("")).toContain("the smoke test did not pass");
});

/** A platform's report written `hours` ago. */
const reported = (
  platform: PlatformId,
  hours: number,
): { platform: PlatformId; run: string; at: string } => ({
  at: ago(hours),
  platform,
  run: RUN,
});

test("each platform without a report, or with one older than 36 hours, is named", () => {
  const [stale = "macos-arm64", missing = "windows-arm64", ...rest] = ALL_PLATFORMS;
  const found = [
    reported(stale, STALL_HOURS + ONE),
    ...rest.map((each) => reported(each, STALL_HOURS - ONE)),
  ];
  const lines = platformStall(found, NOW);
  expect(lines).toHaveLength(ALL_PLATFORMS.length - rest.length);
  expect(lines.some((line) => line.includes(stale))).toBe(true);
  expect(lines.some((line) => line.includes(missing))).toBe(true);
});

test("the record a failed run writes keeps the earlier `passed`", () => {
  const earlier = passedAgo(VARIANT, STALL_HOURS);
  const next = variantRecord([earlier], {
    at: NOW.toISOString(),
    reason: "the smoke test did not pass",
    run: LATER_RUN,
    state: "failed",
    variant: VARIANT,
  });
  expect(next.passed).toBe(earlier.passed);
  expect(next.state).toBe("failed");
  expect(next.run).toBe(LATER_RUN);
});

test("the record of a run that published or found nothing changed has passed now", () => {
  const earlier = passedAgo(VARIANT, STALL_HOURS);
  for (const state of ["published", "unchanged"] as const) {
    const next = variantRecord([earlier], {
      at: NOW.toISOString(),
      reason: "",
      run: LATER_RUN,
      state,
      variant: VARIANT,
    });
    expect(next.passed).toBe(NOW.toISOString());
  }
});

test("a variant that has never passed has no `passed` after a failed run", () => {
  const next = variantRecord([], {
    at: NOW.toISOString(),
    reason: "it has no result",
    run: RUN,
    state: "failed",
    variant: VARIANT,
  });
  expect(next.passed).toBeUndefined();
});

test("a decision to publish is published only once the release succeeded", () => {
  const publish = { reason: "its layers changed", state: "publish" } as const;
  expect(outcomeOf(publish, "success").state).toBe("published");
  expect(outcomeOf(publish, "failure").state).toBe("failed");
  expect(outcomeOf(publish, "skipped").state).toBe("failed");
});

test("a decision that was never taken fails the variant", () => {
  const none: readonly VariantDecision[] = [];
  const [never] = none;
  expect(outcomeOf(never, "skipped").state).toBe("failed");
});

test("an unchanged, held or failed decision is recorded as it is", () => {
  for (const state of ["unchanged", "held", "failed"] as const) {
    expect(outcomeOf({ reason: "why", state }, "skipped")).toEqual({ reason: "why", state });
  }
});

test("each variant's record is read back from its own tag", async () => {
  const registry = await layout();
  const [first, second] = [passedAgo(VARIANT, ONE), passedAgo(OTHER, STALL_HOURS)];
  await pushVariantStatus(first, registry);
  await pushVariantStatus(second, registry);
  const found = await readVariantStatuses(registry);
  expect(found.toSorted((one, other) => one.variant.localeCompare(other.variant))).toEqual(
    [first, second].toSorted((one, other) => one.variant.localeCompare(other.variant)),
  );
});
