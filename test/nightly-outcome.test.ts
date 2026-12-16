// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { NIGHTLY_HOURS, nightlyStall } from "../src/publish/stall";
import { expect, test } from "bun:test";
import type { NightlyStatus } from "../src/publish/status";
import { outcomeOf } from "../src/publish/nightly";

const RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/1";
const WRITTEN = "2026-12-16T05:17:00Z";
const MS_PER_HOUR = 3_600_000;
const ONE = 1;
const NONE = 0;

/** The moment `hours` after the status was written. */
const after = (hours: number): Date => new Date(Date.parse(WRITTEN) + hours * MS_PER_HOUR);

const status = (state: NightlyStatus["state"]): NightlyStatus => ({
  at: WRITTEN,
  reason: "Published windows-arm64-release-armv8-a.",
  run: RUN,
  state,
});

test("a nightly that never decided is held, and its reason points at the run", () => {
  const outcome = outcomeOf({ decided: "", reason: "", tagged: "skipped" });
  expect(outcome.state).toBe("held");
  expect(outcome.reason).toContain("run");
});

test("a nightly that decided to publish but did not move its tags is held", () => {
  const outcome = outcomeOf({ decided: "published", reason: "Published a.", tagged: "skipped" });
  expect(outcome.state).toBe("held");
  expect(outcome.reason).toStartWith("Published a.");
  expect(outcome.reason).toContain("publish or tag step failed");
});

test("a nightly that decided to publish and moved its tags is published", () => {
  expect(outcomeOf({ decided: "published", reason: "Published a.", tagged: "success" })).toEqual({
    reason: "Published a.",
    state: "published",
  });
});

test("a nightly that found nothing changed is unchanged, whatever the tag job did", () => {
  const reason = "Published nothing: nothing changed.";
  expect(outcomeOf({ decided: "unchanged", reason, tagged: "skipped" }).state).toBe("unchanged");
});

test("no status is a stall", () => {
  expect(nightlyStall([], after(NONE))).toHaveLength(ONE);
});

test("a published status within the allowed age is no stall", () => {
  expect(nightlyStall([status("published")], after(NIGHTLY_HOURS))).toEqual([]);
});

test("a status older than the allowed age is a stall, naming its run", () => {
  const lines = nightlyStall([status("unchanged")], after(NIGHTLY_HOURS + ONE));
  expect(lines).toHaveLength(ONE);
  expect(lines[NONE]).toContain(RUN);
});

test("a held status is a stall, giving its reason", () => {
  const lines = nightlyStall([status("held")], after(ONE));
  expect(lines).toHaveLength(ONE);
  expect(lines[NONE]).toContain("Published windows-arm64-release-armv8-a.");
});
