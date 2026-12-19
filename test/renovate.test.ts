// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readEnvironment, readPins } from "../src/pins";
import { basename, join } from "node:path/posix";
import { expect, test } from "bun:test";
import { isTable } from "../src/toml-table";
import { readFile } from "node:fs/promises";

const ROOT = join(import.meta.dir, "..");
const ENVIRONMENT_PATH = "pins/environment.toml";
const TOOLCHAIN_PATH = "pins/toolchain.toml";
const CUSTOM_PREFIX = "custom.";
const PLACEHOLDER = "{version}";
const NONE = 0;
/** A pin is read by exactly one manager. */
const ONCE = 1;
/** A string of a JSONata expression. */
const QUOTED = /"(?<text>[^"]*)"/gu;
/** The OpenPGP signature and the Sigstore bundle published beside each LLVM release file. */
const CHECKED_BESIDE = [".sig", ".jsonl"];
/** A pattern of `managerFilePatterns` written as a regular expression: `/…/`. */
const SLASHED = /^\/(?<source>.*)\/$/u;

type Groups = Readonly<Record<string, string | undefined>>;
type Table = Readonly<Record<string, unknown>>;

/** One match of a pattern: its named groups and the whole text it matched. */
interface Match {
  readonly groups: Groups;
  readonly whole: string;
}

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

/** Every match of `pattern` in `text`. */
const matchesOf = (pattern: string, text: string): Match[] => {
  const matches: Match[] = [];
  for (const found of text.matchAll(new RegExp(pattern, "gu"))) {
    const [whole = ""] = found;
    matches.push({ groups: found.groups ?? {}, whole });
  }
  return matches;
};

/** The groups of an outer match with those of a match inside it, which win where both name one. */
const merged = (outer: Groups, inner: Groups): Groups =>
  Object.fromEntries([...Object.entries(outer), ...Object.entries(inner)]);

/**
 * The named groups of each match of the patterns in `text`, each pattern searched for in turn: in
 * the whole text when `recursive` is false, and otherwise in each match of the pattern before it,
 * with the groups of every level merged, as Renovate's `recursive` strategy does.
 */
const matched = (patterns: readonly string[], text: string, recursive: boolean): Groups[] => {
  if (!recursive) {
    return patterns.flatMap((pattern) => matchesOf(pattern, text).map(({ groups }) => groups));
  }
  const [pattern = "", ...inner] = patterns;
  if (patterns.length === NONE) {
    return [{}];
  }
  return matchesOf(pattern, text).flatMap(({ groups, whole }) =>
    matched(inner, whole, recursive).map((deeper) => merged(groups, deeper)),
  );
};

/** What a regex manager of renovate.json extracts from one file: the named groups of each match. */
const extracted = (manager: Table, path: string, text: string): Groups[] => {
  if (manager["customType"] !== "regex" || !readsFile(manager, path)) {
    return [];
  }
  const recursive = manager["matchStringsStrategy"] === "recursive";
  return matched(texts(manager["matchStrings"]), text, recursive);
};

/** The content of renovate.json, which must hold an object. */
const readConfig = async (): Promise<Table> => {
  const config: unknown = JSON.parse(await readFile(join(ROOT, "renovate.json"), "utf8"));
  if (!isTable(config)) {
    throw new Error("renovate.json must hold an object");
  }
  return config;
};

/** The custom datasource that renovate.json defines under `name`, `custom.` and all. */
const customDatasourceNamed = (config: Table, name: string): Table => {
  expect(name.startsWith(CUSTOM_PREFIX)).toBe(true);
  const { customDatasources: datasources } = config;
  if (!isTable(datasources)) {
    throw new Error("renovate.json must define customDatasources");
  }
  const datasource = datasources[name.slice(CUSTOM_PREFIX.length)];
  if (!isTable(datasource)) {
    throw new Error(`renovate.json defines no custom datasource \`${name}\``);
  }
  return datasource;
};

/**
 * The custom datasource, defined in renovate.json, through which a regex manager reads the pin of
 * `path` whose version is `version`, with the `packageName` the pin's marker gives.
 */
const customDatasourceOf = async (
  path: string,
  version: string,
): Promise<{ datasource: Table; packageName: string }> => {
  const [config, text] = await Promise.all([readConfig(), readFile(join(ROOT, path), "utf8")]);
  const found = tables(config["customManagers"])
    .flatMap((manager) => extracted(manager, path, text))
    .filter((groups) => groups["currentValue"] === version);
  expect(found).toHaveLength(ONCE);
  const [{ datasource: name = "", packageName = "" } = {}] = found;
  return { datasource: customDatasourceNamed(config, name), packageName };
};

test("Renovate reads the Xcode pin through a custom datasource that renovate.json defines", async () => {
  const env = await readEnvironment(join(ROOT, "pins"));
  const { packageName } = await customDatasourceOf(ENVIRONMENT_PATH, env.xcode);
  expect(packageName).not.toBe("");
});

/** The pin of LLVM's release build, from which the toolchain layer is made. */
const llvmPin = async (): Promise<Component> => {
  const pins = await readPins(join(ROOT, "pins"), { forBuild: true });
  const llvm = pins.find((component) => component.build === "llvm-release");
  if (!llvm) {
    throw new Error("no component of pins/ is built as `llvm-release`");
  }
  return llvm;
};

/** The strings of JSONata expressions. */
const stringsIn = (expressions: readonly string[]): string[] => {
  const strings: string[] = [];
  for (const expression of expressions) {
    for (const found of expression.matchAll(QUOTED)) {
      const { text = "" } = found.groups ?? {};
      strings.push(text);
    }
  }
  return strings;
};

test("Renovate offers an LLVM release only when it has every file the toolchain downloads", async () => {
  const llvm = await llvmPin();
  const { datasource } = await customDatasourceOf(TOOLCHAIN_PATH, llvm.version);
  const downloaded = Object.values(llvm.assets ?? {}).map(({ url }) => basename(url));
  expect(downloaded).not.toHaveLength(NONE);
  const strings = stringsIn(texts(datasource["transformTemplates"]));
  // Each file name holds the placeholder; the bare placeholder is what is replaced.
  const required = strings.filter((text) => text.includes(PLACEHOLDER) && text !== PLACEHOLDER);
  expect(new Set(required)).toEqual(new Set(downloaded));
  // Beside each file, verify-llvm and the toolchain jobs download its signature and its bundle.
  expect(CHECKED_BESIDE.filter((suffix) => !strings.includes(suffix))).toEqual([]);
});
