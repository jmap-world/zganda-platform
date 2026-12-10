// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Table,
  labelOf,
  oneOf,
  onlyKeys,
  readTable,
  refuse,
  tablesAt,
  text,
} from "./toml-table";
import { PLATFORM_IDS } from "./components";
import type { PlatformId } from "./platform";

/**
 * A platform whose builds are stopped: the plan leaves out its layers, so that one platform's
 * failure does not hold back the others.
 */
export interface BlockedPlatform {
  readonly platform: PlatformId;
  /** The component whose build fails on the platform. */
  readonly component: string;
  readonly reason: string;
  /** The day the platform was blocked, as `YYYY-MM-DD`. */
  readonly since: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const platformOf = oneOf(PLATFORM_IDS, "platform");

/** A day as `YYYY-MM-DD`, quoted, so that it reads the same in every TOML parser. */
const dayOf = (table: Table, where: string): string => {
  const since = text(table, "since", where);
  if (!DAY.test(since) || Number.isNaN(Date.parse(since))) {
    return refuse(where, `\`since\` must be a day written as "YYYY-MM-DD", not \`${since}\``);
  }
  return since;
};

const entryOf = (table: Table, path: string): BlockedPlatform => {
  const { platform } = table;
  const where = labelOf({ name: platform }, "blocked platform", path);
  onlyKeys(table, ["platform", "component", "reason", "since"], where);
  return {
    component: text(table, "component", where),
    platform: platformOf(text(table, "platform", where), where),
    reason: text(table, "reason", where),
    since: dayOf(table, where),
  };
};

/** The blocked platforms of a file, `blocked.toml` at the repository's root by default. */
export const readBlocked = async (path = "blocked.toml"): Promise<BlockedPlatform[]> => {
  const table = await readTable(path);
  onlyKeys(table, ["blocked"], path);
  return tablesAt(table, "blocked", path).map((entry) => entryOf(entry, path));
};
