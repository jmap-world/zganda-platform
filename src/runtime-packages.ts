// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { JSONC, file } from "bun";
import { type Table, isTable } from "./toml-table";
import { RefusalError } from "./lib";
import { join } from "node:path/posix";

/** The fields of a `bun.lock` package entry, after its id and its registry. */
const INFO_INDEX = 2;
/** The field of a `bun.lock` package entry that holds its integrity hash. */
const INTEGRITY_INDEX = 3;
const NAME_START = 1;
const ID_INDEX = 0;

/** The kinds of dependency a package installs; peers are followed unless optional. */
const FOLLOWED = ["dependencies", "optionalDependencies", "peerDependencies"] as const;

interface Lock {
  readonly path: string;
  readonly packages: Table;
}

const tableAt = (table: Table, key: string): Table => {
  const { [key]: value = {} } = table;
  if (isTable(value)) {
    return value;
  }
  return {};
};

/** The peers a package can do without, which Bun installs only when something else needs them. */
const optionalPeersOf = (info: Table): Set<string> => {
  const { optionalPeers: listed } = info;
  if (!Array.isArray(listed)) {
    return new Set();
  }
  return new Set(listed.map(String));
};

/** The names a package or the workspace depends on, with whether each is optional. */
const dependenciesOf = (info: Table): (readonly [string, boolean])[] => {
  const peers = optionalPeersOf(info);
  return FOLLOWED.flatMap((kind) =>
    Object.keys(tableAt(info, kind)).map((name) => {
      const optional =
        kind === "optionalDependencies" || (kind === "peerDependencies" && peers.has(name));
      return [name, optional] as const;
    }),
  );
};

/**
 * The lock key of a dependency of the package at `parent`: Bun nests a package under the one that
 * needs it (`parent/name`) when two versions are installed, and keeps it at the top otherwise.
 */
const keyOf = (lock: Readonly<Lock>, parent: string, name: string): string =>
  [`${parent}/${name}`, name].find((key) => Array.isArray(lock.packages[key])) ?? "";

/** The lock key of a wanted package, or "" for an optional one that is not installed. */
const lockedKey = (
  lock: Readonly<Lock>,
  [parent, name, optional]: readonly [string, string, boolean],
): string => {
  const key = keyOf(lock, parent, name);
  if (key === "" && !optional) {
    throw new RefusalError(`${lock.path}: \`${name}\`, which \`${parent}\` needs, is not locked`);
  }
  return key;
};

/** The dependency lists of a package entry. */
const infoOf = (lock: Readonly<Lock>, key: string): Table => {
  const { [key]: entry } = lock.packages;
  if (Array.isArray(entry) && isTable(entry[INFO_INDEX])) {
    return entry[INFO_INDEX];
  }
  return {};
};

/** `<version> <integrity>` of one package entry. */
const resolvedOf = (lock: Readonly<Lock>, key: string): string => {
  const entry = lock.packages[key];
  if (!Array.isArray(entry)) {
    throw new RefusalError(`${lock.path}: \`${key}\` is not a package entry`);
  }
  const { [ID_INDEX]: id, [INTEGRITY_INDEX]: integrity } = entry;
  const version = String(id).slice(String(id).lastIndexOf("@") + NAME_START);
  if (typeof integrity !== "string" || version === "") {
    throw new RefusalError(`${lock.path}: \`${key}\` has no version and integrity`);
  }
  return `${version} ${integrity}`;
};

/** The resolved packages reached from `wanted`, added to `found`. */
const closureOf = (
  lock: Readonly<Lock>,
  wanted: readonly (readonly [string, string, boolean])[],
  found: Readonly<Record<string, string>>,
): Record<string, string> => {
  const [next, ...rest] = wanted;
  if (!next) {
    return Object.fromEntries(Object.entries(found));
  }
  const key = lockedKey(lock, next);
  if (key === "" || key in found) {
    return closureOf(lock, rest, found);
  }
  const below = dependenciesOf(infoOf(lock, key)).map(([dep, soft]) => [key, dep, soft] as const);
  const added = Object.assign(Object.fromEntries(Object.entries(found)), {
    [key]: resolvedOf(lock, key),
  });
  return closureOf(lock, [...rest, ...below], added);
};

/**
 * Lock key → `<version> <integrity>` of every package the scripts load at run time: the
 * `dependencies` of package.json and everything they need, as `bun.lock` resolves them. Their
 * code packs the layers, so a new version of one must rebuild every layer; development packages
 * (the linter, the formatter, the type checker) change no build and are left out.
 */
export const runtimePackages = async (root: string): Promise<Record<string, string>> => {
  const path = join(root, "bun.lock");
  const parsed: unknown = JSONC.parse(await file(path).text());
  if (!isTable(parsed)) {
    throw new RefusalError(`${path} is not a Bun lockfile: run \`bun install\``);
  }
  const workspace = tableAt(tableAt(parsed, "workspaces"), "");
  const lock: Lock = { packages: tableAt(parsed, "packages"), path };
  const wanted = dependenciesOf(workspace)
    .filter(([name]) => name !== "")
    .map(([name, optional]) => ["", name, optional] as const);
  return closureOf(lock, wanted, {});
};
