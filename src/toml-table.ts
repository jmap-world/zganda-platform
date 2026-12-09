// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { TOML, file } from "bun";
import { RefusalError } from "./lib";

/** A TOML table as parsed, before its keys are checked. */
export type Table = Readonly<Record<string, unknown>>;

export const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Refuses an entry. `where` names the file and the entry, so the message says what to fix. */
export const refuse = (where: string, problem: string): never => {
  throw new RefusalError(`${where}: ${problem}`);
};

/** What a TOML text holds; a text that does not parse is refused, naming its file. */
export const parseToml = (content: string, path: string): unknown => {
  try {
    return TOML.parse(content);
  } catch (error) {
    throw new RefusalError(`${path}: not valid TOML: ${String(error)}`, { cause: error });
  }
};

/** The table a TOML file holds; a file that does not parse is refused, naming it. */
export const readTable = async (path: string): Promise<Table> => {
  const content = await file(path).text();
  const parsed = parseToml(content, path);
  if (!isTable(parsed)) {
    return refuse(path, "not a TOML table");
  }
  return parsed;
};

/** How a refusal names an entry: its file, its kind and its name. */
export const labelOf = (table: Table, kind: string, path: string): string => {
  const { name } = table;
  if (typeof name !== "string") {
    return `${path}: a ${kind} without a name`;
  }
  return `${path}: ${kind} \`${name}\``;
};

export const onlyKeys = (table: Table, allowed: readonly string[], where: string): void => {
  for (const key of Object.keys(table)) {
    if (!allowed.includes(key)) {
      refuse(where, `unknown key \`${key}\`; the keys are ${allowed.join(", ")}`);
    }
  }
};

export const text = (table: Table, key: string, where: string): string => {
  const value = table[key];
  if (typeof value !== "string" || value === "") {
    return refuse(where, `\`${key}\` must be a non-empty string`);
  }
  return value;
};

export const texts = (table: Table, key: string, where: string): string[] => {
  const value = table[key];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return refuse(where, `\`${key}\` must be a list of strings`);
  }
  return value.map(String);
};

export const tableAt = (table: Table, key: string, where: string): Table => {
  const value = table[key];
  if (!isTable(value)) {
    return refuse(where, `\`${key}\` must be a table`);
  }
  return value;
};

/** An array of tables, empty when the key is absent. */
export const tablesAt = (table: Table, key: string, where: string): Table[] => {
  const value = table[key] ?? [];
  if (!Array.isArray(value) || !value.every((item) => isTable(item))) {
    return refuse(where, `\`${key}\` must be an array of tables`);
  }
  return value.filter((item) => isTable(item));
};

/**
 * A reader of one name out of a closed list: it returns the name with the list's type, or refuses
 * the entry, listing the names it accepts.
 */
export const oneOf =
  <Name extends string>(allowed: readonly Name[], what: string) =>
  (value: string, where: string): Name => {
    for (const name of allowed) {
      if (name === value) {
        return name;
      }
    }
    return refuse(where, `unknown ${what} \`${value}\`; use one of ${allowed.join(", ")}`);
  };

/** Refuses the second entry of a kind that has a name already taken in the same file. */
export const refuseRepeats = (names: readonly string[], what: string, where: string): void => {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      refuse(where, `${what} \`${name}\` is named twice`);
    }
    seen.add(name);
  }
};
