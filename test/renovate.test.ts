// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readEnvironment, readPins } from "../src/pins";
import { basename, join } from "node:path/posix";
import { expect, test } from "bun:test";
import { isTable, readTable } from "../src/toml-table";
import { Glob } from "bun";
import { readFile } from "node:fs/promises";

const ROOT = join(import.meta.dir, "..");
const ENVIRONMENT_PATH = "pins/environment.toml";
const TOOLCHAIN_PATH = "pins/toolchain.toml";
const KDE_PATH = "pins/kde.toml";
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

/** The names of the crates that a Cargo manifest takes from a git repository. */
const gitCrates = async (path: string, repository: string): Promise<string[]> => {
  const manifest = await readTable(join(ROOT, path));
  return ["dependencies", "dev-dependencies", "build-dependencies"].flatMap((section) => {
    const { [section]: crates = {} } = manifest;
    if (!isTable(crates)) {
      return [];
    }
    return Object.entries(crates)
      .filter(
        ([, crate]: readonly [string, unknown]) => isTable(crate) && crate["git"] === repository,
      )
      .map(([name]: readonly [string, unknown]) => name);
  });
};

/** Whether a pattern of `matchDepNames`, a regular expression (`/…/`) or a glob, matches `name`. */
const matchesName = (pattern: string, name: string): boolean => {
  const { groups: { source = "" } = {} } = SLASHED.exec(pattern) ?? {};
  if (source !== "") {
    return new RegExp(source, "u").test(name);
  }
  return new Glob(pattern).match(name);
};

/** The groups that the package rules of renovate.json put the dependency `name` in. */
const groupsOf = (config: Table, name: string): unknown[] =>
  tables(config["packageRules"])
    .filter((rule) => texts(rule["matchDepNames"]).some((pattern) => matchesName(pattern, name)))
    .map((rule) => rule["groupName"]);

test("Renovate moves every crate of the CXX-Qt repository in one pull request", async () => {
  const [config, crates] = await Promise.all([
    readConfig(),
    gitCrates("smoke/Cargo.toml", "https://github.com/KDAB/cxx-qt"),
  ]);
  expect(crates).not.toHaveLength(NONE);
  // Renovate names a crate taken from git by its key in the manifest.
  const groups = Object.fromEntries(crates.map((name) => [name, groupsOf(config, name)]));
  expect(groups).toEqual(Object.fromEntries(crates.map((name) => [name, ["CXX-Qt"]])));
});

/** What the regex managers of renovate.json read in the file of the KDE pins. */
const kdePinsFound = async (): Promise<ReturnType<typeof extracted>> => {
  const [config, text] = await Promise.all([readConfig(), readFile(join(ROOT, KDE_PATH), "utf8")]);
  return tables(config["customManagers"]).flatMap((manager) => extracted(manager, KDE_PATH, text));
};

test("Renovate reads every KDE pin from the project's mirror on GitHub", async () => {
  const [found, pins] = await Promise.all([
    kdePinsFound(),
    readPins(join(ROOT, "pins"), { forBuild: true }),
  ]);
  const names = pins.filter(({ layers }) => layers.includes("kde")).map(({ name }) => name);
  // A pin that follows a branch names the mirror's whole address, in depName.
  const mirrors = found.map(({ depName = "", packageName }) =>
    (packageName ?? depName).replace("https://github.com/", ""),
  );
  expect(mirrors.toSorted()).toEqual(names.map((name) => `KDE/${name}`).toSorted());
  const released = found.filter(({ packageName = "" }) => packageName !== "");
  expect(new Set(released.map(({ datasource }) => datasource))).toEqual(new Set(["github-tags"]));
});

test("Renovate moves the KDE Frameworks together", async () => {
  const [config, found] = await Promise.all([readConfig(), kdePinsFound()]);
  // The groups are matched by depName, so it must name the project's path, not the mirror's.
  const frameworks = found.filter(({ depName = "" }) => depName.startsWith("frameworks/"));
  expect(frameworks).not.toHaveLength(NONE);
  for (const { depName = "" } of frameworks) {
    expect(groupsOf(config, depName)).toEqual(["KDE Frameworks"]);
  }
});
