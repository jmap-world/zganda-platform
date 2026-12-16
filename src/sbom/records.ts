// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The layer records an SBOM is made from, read from the files the builds wrote and checked. */

import { type LayerName, layerNameOf } from "../layer-names";
import { fieldOf, isObject, itemsOf, textAt, textOf } from "./json";
import type { FlagsView } from "../recipes/common";
import type { LayerRecord } from "../build-layer";
import { RefusalError } from "../lib";
import { file } from "bun";
import { join } from "node:path/posix";
import { layersOfVariant } from "../layers";
import { recordName } from "../build-inputs";
import { variantById } from "../platform";

/** The strings of a JSON array, refused when it is anything else. */
const textsOf = (value: unknown, where: string): string[] => {
  if (!Array.isArray(value) || !value.every((item: unknown) => typeof item === "string")) {
    throw new RefusalError(`${where} is not a list of strings`);
  }
  return value.map((item: unknown) => textOf(item));
};

/** A JSON object of strings, refused when it is anything else. */
const textRecordOf = (value: unknown, where: string): Record<string, string> => {
  if (!isObject(value) || !Object.values(value).every((item) => typeof item === "string")) {
    throw new RefusalError(`${where} is not an object of strings`);
  }
  return Object.fromEntries(Object.keys(value).map((key) => [key, textOf(value[key])] as const));
};

/** A text field that must be there. */
const requiredText = (value: unknown, key: string, where: string): string => {
  const found = textAt(value, key);
  if (found === "") {
    throw new RefusalError(`${where} has no \`${key}\``);
  }
  return found;
};

const recordComponentOf = (value: unknown, where: string): LayerRecord["components"][number] => ({
  name: requiredText(value, "name", where),
  options: textsOf(fieldOf(value, "options"), `${where}: options`),
  patches: itemsOf(fieldOf(value, "patches")).map((patch) => ({
    file: requiredText(patch, "file", `${where}: a patch`),
    sha256: requiredText(patch, "sha256", `${where}: a patch`),
  })),
  sha256: requiredText(value, "sha256", where),
  version: requiredText(value, "version", where),
});

const flagsOf = (value: unknown, where: string): FlagsView => ({
  cflags: textsOf(fieldOf(value, "cflags"), `${where}: cflags`),
  cxxflags: textsOf(fieldOf(value, "cxxflags"), `${where}: cxxflags`),
  env: textRecordOf(fieldOf(value, "env"), `${where}: flags env`),
  ldflags: textsOf(fieldOf(value, "ldflags"), `${where}: ldflags`),
  rustflags: textsOf(fieldOf(value, "rustflags"), `${where}: rustflags`),
});

/** A layer record, as the build wrote it, checked to hold what the SBOM reads. */
export const recordFrom = (value: unknown, where: string): LayerRecord => {
  const epoch = fieldOf(value, "epoch");
  if (typeof epoch !== "number") {
    throw new RefusalError(`${where} has no \`epoch\``);
  }
  const planned = fieldOf(value, "planned");
  if (typeof planned !== "boolean") {
    throw new RefusalError(`${where} has no \`planned\``);
  }
  return {
    archiveSha256: requiredText(value, "archiveSha256", where),
    components: itemsOf(fieldOf(value, "components")).map((entry) =>
      recordComponentOf(entry, `${where}: a component`),
    ),
    environment: textRecordOf(fieldOf(value, "environment"), `${where}: environment`),
    epoch,
    flags: flagsOf(fieldOf(value, "flags"), where),
    identity: requiredText(value, "identity", where),
    key: requiredText(value, "key", where),
    layer: layerNameOf(requiredText(value, "layer", where)),
    planned,
    tools: textRecordOf(fieldOf(value, "tools"), `${where}: tools`),
  };
};

/** The record of one layer, from its file in a directory. */
const readRecord = async (dir: string, layer: LayerName, key: string): Promise<LayerRecord> => {
  const path = join(dir, recordName(layer, key));
  const text = await file(path)
    .text()
    .catch((error: unknown) => {
      throw new RefusalError(`${path} is missing: give the records of every layer of the variant`, {
        cause: error,
      });
    });
  const parsed: unknown = JSON.parse(text);
  return recordFrom(parsed, path);
};

/** The records of a variant's layers, in build order. */
export const readRecords = async (variant: string, dir: string): Promise<LayerRecord[]> => {
  const layers = layersOfVariant(variantById(variant));
  const records = await Promise.all(
    layers.map(async ({ key, layer }) => {
      const found = await readRecord(dir, layer, key);
      return found;
    }),
  );
  return records;
};
