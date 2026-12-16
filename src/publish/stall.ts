// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * What the stall check reports: the ways the platform can stop moving without any run failing
 * loudly. Each check gives the lines that describe a stall, and none when there is nothing to
 * report.
 */

import type { NightlyStatus, ReproStatus } from "./status";
import type { BlockedPlatform } from "../blocked";

/**
 * How old the last nightly's outcome may be. The nightly runs every day, and a run can take
 * hours, so a day and a half allows for one slow run but not for a missed one.
 */
export const NIGHTLY_HOURS = 36;
const MS_PER_HOUR = 3_600_000;
const NONE = 0;

/**
 * The last nightly's outcome, when it is missing, older than `NIGHTLY_HOURS` or held. Its age is
 * what counts, not the variants' tags: on a night that changed nothing they do not move.
 */
export const nightlyStall = (
  found: readonly Readonly<NightlyStatus>[],
  now: Readonly<Date>,
): string[] => {
  if (found.length === NONE) {
    return ["No nightly has written nightly-status."];
  }
  return found.flatMap((status) => {
    const hours = (now.getTime() - Date.parse(status.at)) / MS_PER_HOUR;
    const lines: string[] = [];
    if (hours > NIGHTLY_HOURS) {
      lines.push(
        `The last nightly wrote its status at ${status.at}, more than ${String(NIGHTLY_HOURS)} hours ago: ${status.run}`,
      );
    }
    if (status.state === "held") {
      lines.push(`The last nightly held the set: ${status.reason} (${status.run})`);
    }
    return lines;
  });
};

/** The cold rebuild's verdict, when it holds the nightly, with every path that differs. */
export const reproStall = (found: readonly Readonly<ReproStatus>[]): string[] =>
  found.flatMap((status) => {
    if (status.state !== "hold") {
      return [];
    }
    const paths = status.differing.map(
      (entry) => `${entry.layer}@${entry.key}: ${entry.paths.join(", ")}`,
    );
    return [`The weekly cold rebuild holds every nightly: ${status.run}`, ...paths];
  });

/** Each platform blocked.toml lists, which publishes nothing until it builds again. */
export const blockedStall = (blocked: readonly BlockedPlatform[]): string[] =>
  blocked.map(
    (entry) =>
      `${entry.platform} is blocked by ${entry.component} since ${entry.since}: ${entry.reason}`,
  );
