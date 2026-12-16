// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { isTable } from "../src/toml-table";
import { join } from "node:path/posix";
import { readEnvironment } from "../src/pins";
import { readFile } from "node:fs/promises";

const ROOT = join(import.meta.dir, "..");
const ENVIRONMENT_PATH = "pins/environment.toml";
const CUSTOM_PREFIX = "custom.";
/** A pin is read by exactly one manager. */
const ONCE = 1;
/** A pattern of `managerFilePatterns` written as a regular expression: `/…/`. */
const SLASHED = /^\/(?<source>.*)\/$/u;

type Groups = Readonly<Record<string, string | undefined>>;
type Table = Readonly<Record<string, unknown>>;

/** A value of renovate.json that must be a list of strings. */
const texts = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
};

/** The tables of a value of renovate.json that must be a list of tables. */
const tables = (value: unknown): Table[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is Table => isTable(item));
};

/** Whether a manager's `managerFilePatterns` select the file at `path`. */
const readsFile = (manager: Table, path: string): boolean =>
  texts(manager["managerFilePatterns"]).some((pattern) => {
    const { groups: { source = "" } = {} } = SLASHED.exec(pattern) ?? {};
    return source !== "" && new RegExp(source, "u").test(path);
  });

/** What a regex manager of renovate.json extracts from one file: the named groups of each match. */
const extracted = (manager: Table, path: string, text: string): Groups[] => {
  if (manager["customType"] !== "regex" || !readsFile(manager, path)) {
    return [];
  }
  const groups: Groups[] = [];
  for (const pattern of texts(manager["matchStrings"])) {
    for (const found of text.matchAll(new RegExp(pattern, "gu"))) {
      groups.push(found.groups ?? {});
    }
  }
  return groups;
};

/** The content of renovate.json, which must hold an object. */
const readConfig = async (): Promise<Table> => {
  const config: unknown = JSON.parse(await readFile(join(ROOT, "renovate.json"), "utf8"));
  if (!isTable(config)) {
    throw new Error("renovate.json must hold an object");
  }
  return config;
};

test("Renovate reads the Xcode pin through a custom datasource that renovate.json defines", async () => {
  const [config, text, env] = await Promise.all([
    readConfig(),
    readFile(join(ROOT, ENVIRONMENT_PATH), "utf8"),
    readEnvironment(join(ROOT, "pins")),
  ]);
  const found = tables(config["customManagers"])
    .flatMap((manager) => extracted(manager, ENVIRONMENT_PATH, text))
    .filter((groups) => groups["currentValue"] === env.xcode);
  expect(found).toHaveLength(ONCE);
  const [{ datasource = "", packageName = "" } = {}] = found;
  expect(packageName).not.toBe("");
  expect(datasource.startsWith(CUSTOM_PREFIX)).toBe(true);
  const { customDatasources: datasources } = config;
  if (!isTable(datasources)) {
    throw new Error("renovate.json must define customDatasources");
  }
  expect(Object.keys(datasources)).toContain(datasource.slice(CUSTOM_PREFIX.length));
});
