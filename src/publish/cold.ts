// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The weekly cold rebuild: each layer built from nothing is compared with the layer published
 * for the same identity, and any difference holds every nightly until a later cold run is clear.
 * A layer whose identity has nothing published, because an input moved since, has nothing to be
 * compared with and holds nothing.
 */

import { type Differing, type ReproStatus, pushReproStatus } from "./status";
import { GHCR, type Registry, layerTag } from "../oci";
import { fieldOf, itemsOf, textAt, textOf } from "../sbom/json";
import { file, write } from "bun";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Below } from "../below";
import { RefusalError } from "../lib";
import { archiveName } from "../build-inputs";
import { compareArchives } from "../compare";
import { join } from "node:path/posix";
import { pullLayer } from "./pull";
import { tagsOf } from "./ghcr";

const NONE = 0;

/** One layer's comparison, as each compare job writes it. */
export interface Compared {
  readonly layer: string;
  readonly key: string;
  readonly identity: string;
  /** False when nothing is published at the layer's identity. */
  readonly compared: boolean;
  readonly paths: readonly string[];
}

/** Compares the archive this run built with the published one, pulled into `dir`. */
const compareIn = async (
  layer: Readonly<Below>,
  artifacts: string,
  where: Readonly<{ dir: string; registry: Registry }>,
): Promise<string[]> => {
  await pullLayer(layer, where.dir, { registry: where.registry });
  const name = archiveName(layer.layer, layer.key);
  const paths = await compareArchives(join(where.dir, name), join(artifacts, name), layer);
  return paths;
};

/**
 * Compares the archive this run built for a layer, in `artifacts`, with the one GHCR holds for
 * the same identity, which is pulled, verified, into a temporary directory and removed after.
 */
export const compareLayer = async (
  layer: Readonly<Below>,
  artifacts: string,
  registry: Registry = GHCR,
): Promise<Compared> => {
  const tags = await tagsOf(registry);
  if (!tags.has(layerTag(layer.layer, layer.key, layer.identity))) {
    return {
      compared: false,
      identity: layer.identity,
      key: layer.key,
      layer: layer.layer,
      paths: [],
    };
  }
  const dir = await mkdtemp(join(artifacts, ".published-"));
  try {
    const paths = await compareIn(layer, artifacts, { dir, registry });
    return { compared: true, identity: layer.identity, key: layer.key, layer: layer.layer, paths };
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/** Writes a comparison where the verdict job finds it. */
export const writeCompared = async (compared: Readonly<Compared>, path: string): Promise<void> => {
  await write(path, JSON.stringify(compared));
};

/** Every comparison in a directory, each a JSON file of one compare job. */
const readCompared = async (dir: string): Promise<Compared[]> => {
  const listed = await readdir(dir);
  const names = listed.filter((name) => name.endsWith(".json")).toSorted();
  const found = await Promise.all(
    names.map(async (name): Promise<Compared> => {
      const value: unknown = JSON.parse(await file(join(dir, name)).text());
      return {
        compared: fieldOf(value, "compared") === true,
        identity: textAt(value, "identity"),
        key: textAt(value, "key"),
        layer: textAt(value, "layer"),
        paths: itemsOf(fieldOf(value, "paths")).map((path) => textOf(path)),
      };
    }),
  );
  return found;
};

/** The verdict of a cold run's comparisons: `hold` when any layer differs. */
export const verdictOf = (compared: readonly Compared[], runUrl: string): ReproStatus => {
  const differing: Differing[] = compared
    .filter((entry) => entry.paths.length > NONE)
    .map(({ key, layer, paths }) => ({ key, layer, paths }));
  if (differing.length > NONE) {
    return { differing, run: runUrl, state: "hold" };
  }
  return { differing, run: runUrl, state: "clear" };
};

/** The job summary of a verdict, in Markdown: what was compared and every path that differs. */
export const summaryOf = (
  compared: readonly Compared[],
  verdict: Readonly<ReproStatus>,
): string => {
  const same = compared.filter((entry) => entry.compared && entry.paths.length === NONE).length;
  const skipped = compared.filter((entry) => !entry.compared).length;
  const lines = [
    `## Cold rebuild: ${verdict.state}`,
    "",
    `${String(same)} layers reproduce; ${String(verdict.differing.length)} differ; ${String(skipped)} have nothing published at their identity.`,
    ...verdict.differing.flatMap((entry) => [
      "",
      `### ${entry.layer}@${entry.key}`,
      "",
      ...entry.paths.map((path) => `- \`${path}\``),
    ]),
  ];
  return `${lines.join("\n")}\n`;
};

/**
 * Pushes the verdict of every comparison in `dir` as `repro-status`, and returns the summary.
 * A run that compared nothing is refused: a verdict of `clear` must rest on a comparison.
 */
export const pushVerdict = async (
  dir: string,
  runUrl: string,
  registry: Registry = GHCR,
): Promise<{ summary: string; verdict: ReproStatus }> => {
  const compared = await readCompared(dir);
  if (!compared.some((entry) => entry.compared)) {
    throw new RefusalError(
      `${dir} holds no comparison with a published layer: the verdict is left as it was`,
    );
  }
  const verdict = verdictOf(compared, runUrl);
  await pushReproStatus(verdict, registry);
  return { summary: summaryOf(compared, verdict), verdict };
};
