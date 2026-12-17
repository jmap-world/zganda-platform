// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { isSnapshot, snapshotOf } from "../src/apt-snapshot";

test("the snapshot is the latest 05:00 UTC that has passed", () => {
  expect(snapshotOf(new Date("2026-12-17T04:59:59Z"))).toBe("20261216T050000Z");
  expect(snapshotOf(new Date("2026-12-17T05:00:00Z"))).toBe("20261217T050000Z");
  expect(snapshotOf(new Date("2026-12-17T23:10:00Z"))).toBe("20261217T050000Z");
});

test("a run started before 05:00 on the first of January takes the last day of the year", () => {
  expect(snapshotOf(new Date("2027-01-01T04:59:00Z"))).toBe("20261231T050000Z");
});

test("a snapshot id is a UTC date and time as the snapshot service names it", () => {
  const leapDay = snapshotOf(new Date("2028-02-29T12:00:00Z"));
  expect(isSnapshot("20261216T050000Z")).toBe(true);
  expect(isSnapshot(leapDay)).toBe(true);
  for (const text of [
    "",
    "20261216",
    "20261216T0500Z",
    "20261216T050000",
    "2026-12-16T05:00:00Z",
    "20261316T050000Z",
    "20270229T050000Z",
    "20261216T250000Z",
    " 20261216T050000Z",
    "20261216T050000Z\n",
  ]) {
    expect(isSnapshot(text)).toBe(false);
  }
});
