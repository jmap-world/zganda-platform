// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Kind, type Os, PLATFORMS, type PlatformId, VARIANTS } from "./platform";
import { LAYER_NAMES, type LayerName } from "./layer-names";
import { type Source, address, checksum, expandUrl, readSource } from "./sources";
import {
  type Table,
  labelOf,
  oneOf,
  onlyKeys,
  readTable,
  refuse,
  refuseRepeats,
  tableAt,
  tablesAt,
  text,
  texts,
} from "./toml-table";
import { join } from "node:path/posix";
import { readdir } from "node:fs/promises";

/** The file of a pins directory that holds the build environment. */
export const ENVIRONMENT_FILE = "environment.toml";

const BUILD_SYSTEMS = [
  "llvm-release",
  "msvc",
  "cmake",
  "meson",
  "autotools",
  "configure",
  "openssl",
  "qt",
  "kde",
  "data",
] as const;
export type BuildSystem = (typeof BUILD_SYSTEMS)[number];

export interface Patch {
  readonly file: string;
  readonly sha256: string;
}

export type OptionScope = Os | Kind | PlatformId;

/** The kinds of component an FFmpeg-style `configure` enables one by one. */
export const ENABLED_KINDS = ["decoder", "demuxer", "parser", "hwaccel"] as const;
export type EnabledKind = (typeof ENABLED_KINDS)[number];
export type EnabledLists = Readonly<Partial<Record<EnabledKind, readonly string[]>>>;

/**
 * A component built from source. In the table, `url`, `purl` and `cpe` may hold `{version}` and
 * `{minor}`, so that the version is written once. `purl` and `cpe` are returned filled; `url` is
 * kept as written, and `sourceOf` fills it.
 */
export interface Component extends Source {
  readonly name: string;
  /** The layers it is built in: more than one for Qt's modules that the host tools need too. */
  readonly layers: readonly LayerName[];
  readonly version: string;
  readonly producer: string;
  readonly license: string;
  readonly purl: string;
  readonly cpe?: string;
  readonly build: BuildSystem;
  readonly options: readonly string[];
  readonly optionsBy: Readonly<Partial<Record<OptionScope, readonly string[]>>>;
  readonly platforms?: readonly PlatformId[];
  readonly patches: readonly Patch[];
  /** The directory of the source that is built, when it is not the top. */
  readonly directory?: string;
  /** The features left out of the build. */
  readonly omitted?: readonly string[];
  /**
   * For an FFmpeg-style `configure`: the only components of each kind it enables, which
   * `optionsFor` turns into options after the common ones.
   */
  readonly enable?: EnabledLists;
}

export const PLATFORM_IDS = Object.values(PLATFORMS).map((platform) => platform.id);
const layerOf = oneOf(LAYER_NAMES, "layer");
const buildOf = oneOf(BUILD_SYSTEMS, "build system");
const platformOf = oneOf(PLATFORM_IDS, "platform");
const scopeOf = oneOf<OptionScope>(
  [
    ...Object.values(PLATFORMS).map((platform) => platform.os),
    ...VARIANTS.map((variant) => variant.kind),
    ...PLATFORM_IDS,
  ],
  "operating system, kind or platform",
);

const OPTIONS_PREFIX = "options_";
const NONE = 0;
const COMPONENT_KEYS = [
  "name",
  "layer",
  "version",
  "url",
  "sha256",
  "assets",
  "producer",
  "license",
  "purl",
  "cpe",
  "build",
  "options",
  "platforms",
  "patches",
  "omitted",
  "directory",
  "enable",
];
const kindOf = oneOf(ENABLED_KINDS, "kind of component");

const patchesOf = (table: Table, where: string, forBuild: boolean): Patch[] =>
  tablesAt(table, "patches", where).map((patch) => {
    onlyKeys(patch, ["file", "sha256"], where);
    return { file: text(patch, "file", where), sha256: checksum(patch, where, forBuild) };
  });

/** The `options_<os|kind|platform>` keys, read into one record. */
const optionsByOf = (table: Table, where: string): Component["optionsBy"] => {
  const found: Partial<Record<OptionScope, readonly string[]>> = {};
  for (const key of Object.keys(table).filter((name) => name.startsWith(OPTIONS_PREFIX))) {
    found[scopeOf(key.slice(OPTIONS_PREFIX.length), where)] = texts(table, key, where);
  }
  return found;
};

/** The `platforms` key of a component or tool, when it has one: the platforms it is for. */
export const platformsOf = (
  table: Table,
  where: string,
): { readonly platforms?: readonly PlatformId[] } => {
  if (!("platforms" in table)) {
    return {};
  }
  return { platforms: texts(table, "platforms", where).map((name) => platformOf(name, where)) };
};

/** A purl or CPE, with the version filled in. */
const identifier = (table: Table, key: string, where: string): string =>
  expandUrl(address(text(table, key, where), where, false), text(table, "version", where));

/** The `enable` table: lists of names by kind, only for a build by an FFmpeg-style `configure`. */
const enableOf = (table: Table, where: string): EnabledLists => {
  if (text(table, "build", where) !== "configure") {
    return refuse(where, "`enable` is only for a build by an FFmpeg-style `configure`");
  }
  const lists = tableAt(table, "enable", where);
  const found: Partial<Record<EnabledKind, readonly string[]>> = {};
  for (const key of Object.keys(lists)) {
    const names = texts(lists, key, where);
    refuseRepeats(names, kindOf(key, where), where);
    found[kindOf(key, where)] = names;
  }
  return found;
};

/** The keys a component may leave out. */
const optionalOf = (
  table: Table,
  where: string,
): Pick<Component, "cpe" | "directory" | "enable" | "omitted" | "platforms"> => {
  const found: {
    cpe?: string;
    directory?: string;
    enable?: EnabledLists;
    omitted?: readonly string[];
  } = {};
  if ("enable" in table) {
    found.enable = enableOf(table, where);
  }
  if ("directory" in table) {
    found.directory = text(table, "directory", where);
  }
  if ("cpe" in table) {
    found.cpe = identifier(table, "cpe", where);
  }
  if ("omitted" in table) {
    found.omitted = texts(table, "omitted", where);
  }
  return Object.assign(found, platformsOf(table, where));
};

/**
 * The `layer` key: one layer's name, or a list of the names of the layers a component is built in
 * each, without repeats.
 */
const layersOf = (table: Table, where: string): LayerName[] => {
  if (typeof table["layer"] === "string") {
    return [layerOf(text(table, "layer", where), where)];
  }
  const names = texts(table, "layer", where);
  if (names.length === NONE) {
    return refuse(where, "`layer` must name a layer, or list one or more");
  }
  refuseRepeats(names, "layer", where);
  return names.map((name) => layerOf(name, where));
};

const NAME_SHAPE = /^[a-z0-9][a-z0-9._+-]*$/u;

/**
 * A component's name, which names directories of the work and cache trees, so it must be one path
 * segment: a lower-case letter or digit first, then letters, digits and `.`, `_`, `+`, `-`. That
 * leaves out the empty name, `.`, `..` and any separator.
 */
const nameOf = (table: Table, where: string): string => {
  const name = text(table, "name", where);
  if (!NAME_SHAPE.test(name)) {
    refuse(
      where,
      `component name \`${name}\` is not one path segment of lower-case letters, digits and . _ + -, starting with a letter or digit`,
    );
  }
  return name;
};

const componentOf = (table: Table, path: string, forBuild: boolean): Component => {
  const where = labelOf(table, "component", path);
  const plainKeys = Object.keys(table).filter((key) => !key.startsWith(OPTIONS_PREFIX));
  onlyKeys(Object.fromEntries(plainKeys.map((key) => [key, true])), COMPONENT_KEYS, where);
  return Object.assign(readSource(table, where, forBuild), optionalOf(table, where), {
    build: buildOf(text(table, "build", where), where),
    layers: layersOf(table, where),
    license: text(table, "license", where),
    name: nameOf(table, where),
    options: texts(table, "options", where),
    optionsBy: optionsByOf(table, where),
    patches: patchesOf(table, where, forBuild),
    producer: text(table, "producer", where),
    purl: identifier(table, "purl", where),
    version: text(table, "version", where),
  });
};

const componentsIn = async (path: string, forBuild: boolean): Promise<Component[]> => {
  const table = await readTable(path);
  onlyKeys(table, ["component"], path);
  return tablesAt(table, "component", path).map((entry) => componentOf(entry, path, forBuild));
};

/**
 * Every component of the table files in a directory, `environment.toml` excepted: the files in
 * name order, the components of each in file order. With `forBuild`, an empty checksum is refused.
 */
export const readPins = async (
  dir: string,
  mode: { readonly forBuild: boolean },
): Promise<Component[]> => {
  const entries = await readdir(dir);
  const paths = entries
    .filter((name) => name.endsWith(".toml") && name !== ENVIRONMENT_FILE)
    .toSorted()
    .map((name) => join(dir, name));
  const files = await Promise.all(
    paths.map(async (path) => {
      const components = await componentsIn(path, mode.forBuild);
      return components;
    }),
  );
  const seen = new Set<string>();
  for (const [index, components] of files.entries()) {
    for (const { name } of components) {
      if (seen.has(name)) {
        refuse(paths[index] ?? dir, `component \`${name}\` is named twice in ${dir}`);
      }
      seen.add(name);
    }
  }
  return files.flat();
};
