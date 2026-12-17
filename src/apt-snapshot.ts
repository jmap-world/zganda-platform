// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Which snapshot of Ubuntu's archive a run takes its apt packages from. A Linux layer's identity
 * holds the versions of the packages it uses, so packages that changed during the day would make
 * the layers built before the change useless to the jobs after it. Every job of a run therefore
 * installs from snapshot.ubuntu.com as the archive was at one time of the day, worked out once
 * for the run.
 */

/** The hour, UTC, of the one snapshot of each day that runs take their packages from. */
export const SNAPSHOT_HOUR_UTC = 5;

const MS_PER_HOUR = 3_600_000;
const MONTH_FROM_ZERO = 1;
const PAD_MONTH_DAY = 2;
const PAD_YEAR = 4;
/** A snapshot id: a UTC date and time, `YYYYMMDDTHHMMSSZ`. */
const SNAPSHOT_ID =
  /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})T(?<hour>\d{2})(?<minute>\d{2})(?<second>\d{2})Z$/u;

const padded = (value: number, width: number): string => String(value).padStart(width, "0");

/** The latest 05:00 UTC at or before `now`, as snapshot.ubuntu.com names it: 20261216T050000Z. */
export const snapshotOf = (now: Readonly<Date>): string => {
  const day = new Date(now.getTime() - SNAPSHOT_HOUR_UTC * MS_PER_HOUR);
  const date = [
    padded(day.getUTCFullYear(), PAD_YEAR),
    padded(day.getUTCMonth() + MONTH_FROM_ZERO, PAD_MONTH_DAY),
    padded(day.getUTCDate(), PAD_MONTH_DAY),
  ].join("");
  return `${date}T${padded(SNAPSHOT_HOUR_UTC, PAD_MONTH_DAY)}0000Z`;
};

/**
 * Whether a text is a snapshot id: a date and time that exist, written as the snapshot service
 * names them. apt puts any text into the snapshot's URL, and an id that is not one fails only
 * later, as an index the service does not have, after every retry of the update.
 */
export const isSnapshot = (text: string): boolean => {
  const found = SNAPSHOT_ID.exec(text);
  if (found === null) {
    return false;
  }
  const { groups = {} } = found;
  const { day = "", hour = "", minute = "", month = "", second = "", year = "" } = groups;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const parsed = new Date(iso);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === iso;
};
