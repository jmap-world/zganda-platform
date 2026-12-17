// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Located, Where } from "./locate";
import { RefusalError, eachInOrder } from "./lib";
import { archiveName, recordName } from "./build-inputs";
import { copyFile, readdir } from "node:fs/promises";
import { fieldOf, itemsOf, textAt } from "./sbom/json";
import type { LayerName } from "./pins";
import { file } from "bun";
import { isTable } from "./toml-table";
import { join } from "node:path/posix";
import { layerNameOf } from "./layer-names";
import { unpackLayer } from "./unpack";

/**
 * The layers a build job puts below the layer it builds: the artifacts they are uploaded as, the
 * downloads that take them from the runs that made them, and how they are unpacked into the
 * prefix the build installs into, once downloaded or pulled from GHCR under the same file names.
 */

const NONE = 0;
const ONE = 1;
const SHA256 = /^[0-9a-f]{64}$/u;

/** A layer the plan puts below another, as the plan's JSON gives it. */
export interface Below {
  readonly layer: LayerName;
  readonly key: string;
  readonly identity: string;
}

/** One layer of the plan's JSON; `path` names where it was read, for a refusal. */
export const parseLayer = (entry: unknown, path: string): Below => {
  if (
    !isTable(entry) ||
    typeof entry["layer"] !== "string" ||
    typeof entry["key"] !== "string" ||
    typeof entry["identity"] !== "string" ||
    !SHA256.test(entry["identity"])
  ) {
    throw new RefusalError(`${path}: each layer below needs its layer, key and identity`);
  }
  return { identity: entry["identity"], key: entry["key"], layer: layerNameOf(entry["layer"]) };
};

/** The layers in a parsed list of the plan's JSON; `path` names where it was read, for a refusal. */
export const parseBelow = (parsed: unknown, path: string): Below[] => {
  if (!Array.isArray(parsed)) {
    throw new RefusalError(`${path} must hold the plan's \`below\`: a list of layers`);
  }
  return parsed.map((entry: unknown) => parseLayer(entry, path));
};

/** The layers below, from the JSON file the workflow wrote the plan's `below` into. */
export const readBelow = async (path: string): Promise<Below[]> => {
  const parsed: unknown = JSON.parse(await file(path).text());
  return parseBelow(parsed, path);
};

/** The artifact a layer job uploads its archive and record as. */
export const artifactName = (below: Below): string =>
  `layer-${below.layer}-${below.key}-${below.identity}`;

/**
 * The pattern that makes the artifact download take exactly the layers below. The download reads
 * it with minimatch, which expands `{a,b}` but leaves a single name in braces as it is. No layer
 * below is refused: an empty pattern would download every artifact of the run.
 */
export const patternOf = (below: readonly Below[]): string => {
  const names = below.map((entry) => artifactName(entry));
  if (names.length === NONE) {
    throw new RefusalError("there is no layer below to download");
  }
  if (names.length === ONE) {
    return names.join("");
  }
  return `{${names.join(",")}}`;
};

/** The file name of a layer's record. */
const recordOf = (below: Below): string => recordName(below.layer, below.key);

/** The identity a layer's record holds, which must be the one the plan expects. */
const checkRecord = async (path: string, below: Below): Promise<void> => {
  const record: unknown = JSON.parse(await file(path).text());
  if (!isTable(record) || record["identity"] !== below.identity) {
    throw new RefusalError(
      `${path} is not the record of ${below.layer}@${below.key} with identity ${below.identity}`,
    );
  }
};

/** The file name of a layer's packed archive. */
const archiveOf = (below: Below): string => archiveName(below.layer, below.key);

/**
 * Unpacks each layer below, in build order, from the one directory every artifact was downloaded
 * into, into the prefix, and puts its record beside it. Each artifact's files are named after
 * its layer and key, so the artifacts never collide, and the layout is the same whether one
 * layer is below or many. A layer whose archive or record was not downloaded, or whose record
 * holds another identity, is refused before anything is unpacked.
 */
export const unpackBelow = async (
  belowFile: string,
  artifacts: string,
  prefix: string,
): Promise<string> => {
  const below = await readBelow(belowFile);
  const downloaded = await readdir(artifacts).catch((): string[] => []);
  const missing = below.filter(
    (entry) => !downloaded.includes(archiveOf(entry)) || !downloaded.includes(recordOf(entry)),
  );
  if (missing.length > NONE) {
    throw new RefusalError(
      `the layers below were not downloaded: ${missing.map((entry) => artifactName(entry)).join(", ")}`,
    );
  }
  await eachInOrder(below, async (entry) => {
    await checkRecord(join(artifacts, recordOf(entry)), entry);
  });
  await eachInOrder(below, async (entry) => {
    await unpackLayer(join(artifacts, archiveOf(entry)), prefix);
    await copyFile(join(artifacts, recordOf(entry)), join(prefix, recordOf(entry)));
  });
  return below.map((entry) => `${entry.layer}@${entry.key}`).join("\n");
};

/** The artifacts to take from one run, by name and as one download pattern. */
interface RunDownload {
  readonly run: number;
  readonly names: readonly string[];
  readonly pattern: string;
}

/** The runs artifacts are taken from, each once, in the order of the layers. */
const downloadsOf = (located: readonly Located[]): RunDownload[] => {
  const fromRuns: readonly Readonly<{ below: Below; run: number }>[] = located.flatMap(
    ({ below, where }) => {
      if (where.from === "artifact") {
        return [{ below, run: where.run }];
      }
      return [];
    },
  );
  const runs = [...new Set(fromRuns.map((entry) => entry.run))];
  return runs.map((id) => {
    const layers = fromRuns.filter((entry) => entry.run === id).map((entry) => entry.below);
    const names = layers.map((layer) => artifactName(layer));
    return { names, pattern: patternOf(layers), run: id };
  });
};

/**
 * Step outputs for the downloads that follow: `located`, each layer and where it is stored, as
 * `pull` reads it; `runs`, for each run in turn, the names of the artifacts to take from it and
 * the same as a download pattern; and `ghcr`, whether any layer comes from GHCR. Each value is
 * one line of JSON or a word.
 */
export const locatedOutput = (located: readonly Located[]): string => {
  const ghcr = located.some(({ where }) => where.from === "ghcr");
  return [
    `located=${JSON.stringify(located)}`,
    `runs=${JSON.stringify(downloadsOf(located))}`,
    `ghcr=${String(ghcr)}`,
  ].join("\n");
};

/** Where one layer is stored, as `locatedOutput` wrote it. */
const whereOf = (value: unknown, path: string): Where => {
  const from = textAt(value, "from");
  const id = fieldOf(value, "run");
  if (from === "ghcr") {
    return { from };
  }
  if (from === "artifact" && typeof id === "number" && Number.isSafeInteger(id)) {
    return { from, run: id };
  }
  throw new RefusalError(`${path}: each layer needs where it is stored, GHCR or a run's artifact`);
};

/** The layers, and where each is stored, from the file the workflow wrote `located` into. */
export const readLocated = async (path: string): Promise<Located[]> => {
  const parsed: unknown = JSON.parse(await file(path).text());
  if (!Array.isArray(parsed)) {
    throw new RefusalError(`${path} must hold the layers \`locate\` found: a list`);
  }
  const entries = itemsOf(parsed);
  const below = parseBelow(
    entries.map((entry) => fieldOf(entry, "below")),
    path,
  );
  return below.map((layer, index) => ({
    below: layer,
    where: whereOf(fieldOf(entries[index], "where"), path),
  }));
};
