// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CONTAINER_LAYERS, LAYER_NAMES, type LayerName } from "./layer-names";
import { type Component, ENVIRONMENT_FILE, platformsOf, readPins } from "./components";
import { type Source, address, checksum, readSource } from "./sources";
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
import type { PlatformId } from "./platform";
import { join } from "node:path/posix";

/**
 * A build tool that mise does not provide on every platform. One built from a component of the
 * pin table names it in `component`, and takes its version and source from it.
 */
export interface Tool extends Source {
  readonly name: string;
  readonly version: string;
  readonly component?: string;
  /** The platforms whose jobs install it; every platform when not given. */
  readonly platforms?: readonly PlatformId[];
  /** The layers whose jobs install it. */
  readonly jobs: readonly LayerName[];
}

/**
 * A package installed with apt in the Linux container. It has no version: apt installs what the
 * pinned image's archive offers, and each job reads and records what it installed.
 */
/**
 * A job of the Linux container that installs apt packages: a layer's build, the smoke test, or
 * the check of LLVM's release signatures that runs before every toolchain build.
 */
export type AptJob = LayerName | "smoke" | "verify-llvm";

export interface AptPackage {
  readonly name: string;
  readonly jobs: readonly AptJob[];
}

/** A document schema the tests validate against. */
export interface Schema {
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
}

/**
 * The release of Visual Studio Build Tools whose MSVC every Windows job installs and compiles
 * with. A release installs one build of each MSVC package, so the release fixes the compiler.
 */
export interface BuildTools {
  /** The release, such as `18.13.1`. */
  readonly version: string;
  /**
   * The version `cl` prints, such as `19.52.37032`: the build the release installs, which each
   * Windows job checks after the install.
   */
  readonly compiler: string;
  /** The release's fixed-version bootstrapper. */
  readonly url: string;
  readonly sha256: string;
}

export interface Environment {
  /** The image every Linux job runs in, named by its digest. */
  readonly linuxContainer: string;
  readonly xcode: string;
  readonly msvc: BuildTools;
  readonly sourceDateEpoch: number;
  readonly tools: readonly Tool[];
  readonly apt: readonly AptPackage[];
  readonly schemas: readonly Schema[];
}

const layerOf = oneOf(LAYER_NAMES, "layer");
const aptJobOf = oneOf([...CONTAINER_LAYERS, "smoke", "verify-llvm"], "apt job");
const CONTAINER = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
const THREE_NUMBERS = /^\d+\.\d+\.\d+$/u;
const NO_TIME = 0;
const NONE = 0;
const TOOL_KEYS = ["name", "component", "version", "url", "sha256", "assets", "platforms", "jobs"];
const SOURCE_KEYS = ["version", "url", "sha256", "assets"];

const componentNamed = (
  name: string,
  where: string,
  components: readonly Component[],
): Component => {
  const found = components.find((entry) => entry.name === name);
  if (!found) {
    return refuse(where, `component \`${name}\` is not in the pin table`);
  }
  return found;
};

/** The version and source of a tool built from a component: the component's. */
const builtFrom = (
  table: Table,
  where: string,
  components: readonly Component[],
): Source & Pick<Tool, "component" | "version"> => {
  const name = text(table, "component", where);
  const given = SOURCE_KEYS.filter((key) => key in table);
  if (given.length > NONE) {
    refuse(
      where,
      `it takes its version and source from \`${name}\`; remove \`${given.join("`, `")}\``,
    );
  }
  const { assets, sha256 = "", url = "", version } = componentNamed(name, where, components);
  if (assets) {
    return { assets, component: name, version };
  }
  return { component: name, sha256, url, version };
};

const toolSource = (
  table: Table,
  where: string,
  components: readonly Component[],
): Source & Pick<Tool, "component" | "version"> => {
  if ("component" in table) {
    return builtFrom(table, where, components);
  }
  return Object.assign(readSource(table, where, true), { version: text(table, "version", where) });
};

const toolOf = (table: Table, path: string, components: readonly Component[]): Tool => {
  const where = labelOf(table, "[[tool]]", path);
  onlyKeys(table, TOOL_KEYS, where);
  return Object.assign(toolSource(table, where, components), platformsOf(table, where), {
    jobs: texts(table, "jobs", where).map((name) => layerOf(name, where)),
    name: text(table, "name", where),
  });
};

const aptOf = (table: Table, path: string): AptPackage => {
  const where = labelOf(table, "[[apt]]", path);
  if ("version" in table) {
    refuse(where, "`version` is not a key of an apt package: apt installs what the image offers");
  }
  onlyKeys(table, ["name", "jobs"], where);
  return {
    jobs: texts(table, "jobs", where).map((name) => aptJobOf(name, where)),
    name: text(table, "name", where),
  };
};

const schemaOf = (table: Table, path: string): Schema => {
  const where = labelOf(table, "[[schema]]", path);
  onlyKeys(table, ["name", "url", "sha256"], where);
  return {
    name: text(table, "name", where),
    sha256: checksum(table, where, true),
    url: address(text(table, "url", where), where, false),
  };
};

const containerOf = (table: Table, path: string): string => {
  const container = text(table, "linux_container", path);
  if (!CONTAINER.test(container)) {
    refuse(
      path,
      "`linux_container` must name the image by its digest: `<name>:<tag>@sha256:<hex>`",
    );
  }
  return container;
};

/** A version of three dot-separated numbers, such as a Build Tools release or `cl`'s version. */
const threeNumbers = (table: Table, key: string, where: string): string => {
  const value = text(table, key, where);
  if (!THREE_NUMBERS.test(value)) {
    refuse(where, `\`${key}\` must be three numbers joined by dots, such as \`18.13.1\``);
  }
  return value;
};

const buildToolsOf = (table: Table, path: string): BuildTools => {
  const where = `${path} [msvc]`;
  const msvc = tableAt(table, "msvc", path);
  onlyKeys(msvc, ["version", "compiler", "url", "sha256"], where);
  return {
    compiler: threeNumbers(msvc, "compiler", where),
    sha256: checksum(msvc, where, true),
    url: address(text(msvc, "url", where), where, false),
    version: threeNumbers(msvc, "version", where),
  };
};

const epochOf = (table: Table, path: string): number => {
  const { source_date_epoch: epoch } = table;
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < NO_TIME) {
    return refuse(path, "`source_date_epoch` must be a whole number of seconds since 1970");
  }
  return epoch;
};

/**
 * The build environment of `environment.toml` in a directory. Every checksum must be set, those of
 * the directory's components included, since a tool may be built from one.
 */
export const readEnvironment = async (dir = "pins"): Promise<Environment> => {
  const path = join(dir, ENVIRONMENT_FILE);
  const [table, components] = await Promise.all([
    readTable(path),
    readPins(dir, { forBuild: true }),
  ]);
  onlyKeys(
    table,
    ["linux_container", "xcode", "source_date_epoch", "msvc", "tool", "apt", "schema"],
    path,
  );
  const found: Environment = {
    apt: tablesAt(table, "apt", path).map((entry) => aptOf(entry, path)),
    linuxContainer: containerOf(table, path),
    msvc: buildToolsOf(table, path),
    schemas: tablesAt(table, "schema", path).map((entry) => schemaOf(entry, path)),
    sourceDateEpoch: epochOf(table, path),
    tools: tablesAt(table, "tool", path).map((entry) => toolOf(entry, path, components)),
    xcode: text(table, "xcode", path),
  };
  for (const [what, entries] of Object.entries({
    apt: found.apt,
    schema: found.schemas,
    tool: found.tools,
  })) {
    refuseRepeats(
      entries.map((entry) => entry.name),
      `[[${what}]]`,
      path,
    );
  }
  return found;
};
