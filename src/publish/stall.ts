// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * What the stall check reports: the ways a variant or a platform can stop moving without any run
 * failing loudly, as when a platform cannot build and keeps its last release. Each check gives
 * the lines that describe a stall, and none when there is nothing to report.
 */

import { PLATFORMS, VARIANTS } from "../platform";
import type { PlatformStatus, ReproStatus, VariantStatus } from "./status";

/**
 * How long a variant may go without passing, and a platform without reporting. Each platform
 * runs at least twice a day, and a run can take hours, so a day and a half allows for a slow or a
 * failed run but not for a day of them.
 */
export const STALL_HOURS = 36;
const MS_PER_HOUR = 3_600_000;

/** Whether a time is more than `STALL_HOURS` before `now`. */
const isStale = (at: string, now: Readonly<Date>): boolean =>
  (now.getTime() - Date.parse(at)) / MS_PER_HOUR > STALL_HOURS;

/** The line for a variant that has not passed in time, or none. */
const variantLine = (
  id: string,
  found: readonly Readonly<VariantStatus>[],
  now: Readonly<Date>,
): string[] => {
  const status = found.find((each) => each.variant === id);
  if (!status) {
    return [`${id} has no variant-status: no run on main has recorded it.`];
  }
  const last = `its last run ${status.run} was ${status.state} at ${status.at}: ${status.reason}`;
  if (typeof status.passed !== "string") {
    return [`${id} has never passed; ${last}`];
  }
  if (isStale(status.passed, now)) {
    return [
      `${id} last passed at ${status.passed}, more than ${String(STALL_HOURS)} hours ago; ${last}`,
    ];
  }
  return [];
};

/**
 * Each variant that has no record, has never passed, or last passed more than `STALL_HOURS` ago.
 * A pass is a release or a run that found nothing changed, so a variant whose tag stays where it
 * is because nothing moved does not stall.
 */
export const variantStall = (
  found: readonly Readonly<VariantStatus>[],
  now: Readonly<Date>,
): string[] => VARIANTS.flatMap((variant) => variantLine(variant.id, found, now));

/** Each platform whose run has never reported, or last reported more than `STALL_HOURS` ago. */
export const platformStall = (
  found: readonly Readonly<PlatformStatus>[],
  now: Readonly<Date>,
): string[] =>
  Object.values(PLATFORMS).flatMap((platform) => {
    const status = found.find((each) => each.platform === platform.id);
    if (!status) {
      return [`${platform.id} has no platform-status: no run on main has reported.`];
    }
    if (isStale(status.at, now)) {
      return [
        `${platform.id} last reported at ${status.at}, more than ${String(STALL_HOURS)} hours ago: ${status.run}`,
      ];
    }
    return [];
  });

/** Each layer the cold rebuilds hold, with the run that found it and every path that differs. */
export const openHolds = (found: readonly Readonly<ReproStatus>[]): string[] =>
  found.flatMap((status) =>
    status.holds.map(
      (hold) =>
        `${hold.layer}@${hold.key} at ${hold.identity}, found by ${hold.run}: ${hold.paths.join(", ")}`,
    ),
  );
