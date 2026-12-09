// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Kind, type Os, PLATFORMS, type PlatformId, VARIANTS, type Variant } from "./platform";
import { LAYER_NAMES, type LayerName } from "./layer-names";
import { type Source, address, checksum, readSource } from "./sources";
import {
  type Table,
  labelOf,
  oneOf,
  onlyKeys,
  readTable,
  refuse,
  tablesAt,
  text,
  texts,
} from "./toml-table";
import { ENVIRONMENT_FILE } from "./environment";
import { join } from "node:path/posix";
import { readdir } from "node:fs/promises";

export { type Asset, type AssetKey, type Source, expandUrl, sourceOf } from "./sources";
export {
  type AptPackage,
  type Environment,
  type Schema,
  type Tool,
  readEnvironment,
} from "./environment";
export { CONTAINER_LAYERS, LAYER_NAMES, type LayerName } from "./layer-names";

const BUILD_SYSTEMS = [
  "llvm-release",
  "msvc",
  "cmake",
  "meson",
  "autotools",
  "configure",
  "qt",
  "data",
] as const;
export type BuildSystem = (typeof BUILD_SYSTEMS)[number];

export interface Patch {
  readonly file: string;
  readonly sha256: string;
}

export type OptionScope = Os | Kind | PlatformId;

/**
 * A component built from source. `url`, `purl` and `cpe` may hold `{version}` and `{minor}`, so
 * that the version is written once; `expandUrl` fills them.
 */
export interface Component extends Source {
  readonly name: string;
  readonly layer: LayerName;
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
  /** The features left out of the build. */
  readonly omitted?: readonly string[];
}

const PLATFORM_IDS = Object.values(PLATFORMS).map((platform) => platform.id);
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
];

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

/** The keys a component may leave out. */
const optionalOf = (
  table: Table,
  where: string,
): Pick<Component, "cpe" | "omitted" | "platforms"> => {
  const found: { cpe?: string; omitted?: readonly string[]; platforms?: readonly PlatformId[] } =
    {};
  if ("cpe" in table) {
    found.cpe = address(text(table, "cpe", where), where, false);
  }
  if ("omitted" in table) {
    found.omitted = texts(table, "omitted", where);
  }
  if ("platforms" in table) {
    found.platforms = texts(table, "platforms", where).map((name) => platformOf(name, where));
  }
  return found;
};

const componentOf = (table: Table, path: string, forBuild: boolean): Component => {
  const where = labelOf(table, "component", path);
  const plainKeys = Object.keys(table).filter((key) => !key.startsWith(OPTIONS_PREFIX));
  onlyKeys(Object.fromEntries(plainKeys.map((key) => [key, true])), COMPONENT_KEYS, where);
  return Object.assign(readSource(table, where, forBuild), optionalOf(table, where), {
    build: buildOf(text(table, "build", where), where),
    layer: layerOf(text(table, "layer", where), where),
    license: text(table, "license", where),
    name: text(table, "name", where),
    options: texts(table, "options", where),
    optionsBy: optionsByOf(table, where),
    patches: patchesOf(table, where, forBuild),
    producer: text(table, "producer", where),
    purl: address(text(table, "purl", where), where, false),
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

/** The components of one layer that are built on one platform, in table order. */
export const componentsOf = (
  layer: LayerName,
  platform: PlatformId,
  all: readonly Component[],
): Component[] =>
  all.filter(
    (entry) => entry.layer === layer && (entry.platforms ?? PLATFORM_IDS).includes(platform),
  );

/**
 * A component's options for a variant: the common ones, then the operating system's, the kind's
 * and the platform's, so that the more specific can override the more general.
 */
export const optionsFor = (entry: Component, variant: Variant): string[] => {
  const { os } = PLATFORMS[variant.platform];
  const { options, optionsBy } = entry;
  return [
    ...options,
    ...(optionsBy[os] ?? []),
    ...(optionsBy[variant.kind] ?? []),
    ...(optionsBy[variant.platform] ?? []),
  ];
};
