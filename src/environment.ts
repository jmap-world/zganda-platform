// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CONTAINER_LAYERS, LAYER_NAMES, type LayerName } from "./layer-names";
import { type Source, address, checksum, readSource } from "./sources";
import {
  type Table,
  labelOf,
  oneOf,
  onlyKeys,
  readTable,
  refuse,
  refuseRepeats,
  tablesAt,
  text,
  texts,
} from "./toml-table";
import { join } from "node:path/posix";

/** The file of a pins directory that holds the build environment. */
export const ENVIRONMENT_FILE = "environment.toml";

/** A build tool that mise does not provide on every platform. */
export interface Tool extends Source {
  readonly name: string;
  readonly version: string;
  /** The layers whose jobs install it. */
  readonly jobs: readonly LayerName[];
}

/**
 * A package installed with apt in the Linux container. It has no version: apt installs what the
 * pinned image's archive offers, and each job reads and records what it installed.
 */
export interface AptPackage {
  readonly name: string;
  readonly jobs: readonly (LayerName | "smoke")[];
}

/** A document schema the tests validate against. */
export interface Schema {
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
}

export interface Environment {
  /** The image every Linux job runs in, named by its digest. */
  readonly linuxContainer: string;
  readonly xcode: string;
  readonly sourceDateEpoch: number;
  readonly tools: readonly Tool[];
  readonly apt: readonly AptPackage[];
  readonly schemas: readonly Schema[];
}

const layerOf = oneOf(LAYER_NAMES, "layer");
const aptJobOf = oneOf([...CONTAINER_LAYERS, "smoke"], "apt job");
const CONTAINER = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
const NO_TIME = 0;

const toolOf = (table: Table, path: string): Tool => {
  const where = labelOf(table, "[[tool]]", path);
  onlyKeys(table, ["name", "version", "url", "sha256", "assets", "jobs"], where);
  return Object.assign(readSource(table, where, true), {
    jobs: texts(table, "jobs", where).map((name) => layerOf(name, where)),
    name: text(table, "name", where),
    version: text(table, "version", where),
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

const epochOf = (table: Table, path: string): number => {
  const { source_date_epoch: epoch } = table;
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < NO_TIME) {
    return refuse(path, "`source_date_epoch` must be a whole number of seconds since 1970");
  }
  return epoch;
};

/** The build environment of `environment.toml` in a directory. Every checksum must be set. */
export const readEnvironment = async (dir = "pins"): Promise<Environment> => {
  const path = join(dir, ENVIRONMENT_FILE);
  const table = await readTable(path);
  onlyKeys(table, ["linux_container", "xcode", "source_date_epoch", "tool", "apt", "schema"], path);
  const found: Environment = {
    apt: tablesAt(table, "apt", path).map((entry) => aptOf(entry, path)),
    linuxContainer: containerOf(table, path),
    schemas: tablesAt(table, "schema", path).map((entry) => schemaOf(entry, path)),
    sourceDateEpoch: epochOf(table, path),
    tools: tablesAt(table, "tool", path).map((entry) => toolOf(entry, path)),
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
