// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The cold rebuild: each layer built from nothing is compared with the layer stored for the same
 * identity. A layer that differs holds the variants made of it at that identity until a later
 * cold run reproduces it, or until its identity changes. A layer whose identity has nothing
 * stored, because an input moved since, has nothing to be compared with: it neither holds nor
 * clears.
 */

import { GHCR, type Registry, layerTag } from "../oci";
import { type ReproStatus, pushReproStatus, readReproStatus } from "./status";
import { fieldOf, itemsOf, textAt, textOf } from "../sbom/json";
import { file, write } from "bun";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Below } from "../below";
import type { Hold } from "../publish";
import { RefusalError } from "../lib";
import { archiveName } from "../build-inputs";
import { compareArchives } from "../compare";
import { join } from "node:path/posix";
import { pullLayer } from "./pull";
import { summarise } from "./cli-args";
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

/** Writes a comparison where the job that pushes the holds finds it. */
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

/** Whether a hold and a comparison are of the same layer and key, at whatever identity. */
const sameLayer = (hold: Readonly<Hold>, compared: Readonly<Compared>): boolean =>
  hold.layer === compared.layer && hold.key === compared.key;

/**
 * The holds after a cold run: each layer it compared clears its hold when it matches and holds,
 * with this run and its paths, when it differs. A comparison also ends a hold of the same layer
 * and key at another identity: the identity moved, so that hold can no longer hold anything. A
 * layer with nothing stored to compare with, and every layer the run did not compare, of
 * whatever platform, keeps the hold it had.
 */
export const nextHolds = (
  previous: readonly Hold[],
  compared: readonly Compared[],
  run: string,
): Hold[] => {
  const done = compared.filter((entry) => entry.compared);
  const kept = previous.filter((hold) => !done.some((entry) => sameLayer(hold, entry)));
  const added = done
    .filter((entry) => entry.paths.length > NONE)
    .map(({ identity, key, layer, paths }) => ({ identity, key, layer, paths, run }));
  return [...kept, ...added];
};

/** A layer at its identity, as a Markdown list item. */
const itemOf = (entry: Readonly<{ layer: string; key: string; identity: string }>): string =>
  `- ${entry.layer}@${entry.key} at ${entry.identity}`;

/** A section of the summary: a heading and its lines, or nothing when there are no lines. */
const sectionOf = (heading: string, lines: readonly string[]): string[] => {
  if (lines.length === NONE) {
    return [];
  }
  return ["", `### ${heading}`, "", ...lines];
};

/**
 * The job summary of a cold run, in Markdown: what reproduced, every path that differs, each layer
 * with nothing stored to compare with, and the holds that remain.
 */
export const summaryOf = (compared: readonly Compared[], status: Readonly<ReproStatus>): string => {
  const same = compared.filter((entry) => entry.compared && entry.paths.length === NONE).length;
  const differing = compared.filter((entry) => entry.paths.length > NONE);
  const skipped = compared.filter((entry) => !entry.compared);
  const lines = [
    "## Cold rebuild",
    "",
    `${String(same)} layers reproduce; ${String(differing.length)} differ; ${String(skipped.length)} have nothing stored at their identity.`,
    ...differing.flatMap((entry) =>
      sectionOf(
        `${entry.layer}@${entry.key}`,
        entry.paths.map((path) => `- \`${path}\``),
      ),
    ),
    ...sectionOf(
      "Nothing stored to compare with",
      skipped.map((entry) => itemOf(entry)),
    ),
    ...sectionOf(
      "Holds",
      status.holds.map((hold) => `${itemOf(hold)}, found by ${hold.run}`),
    ),
  ];
  return `${lines.join("\n")}\n`;
};

/**
 * What a cold run's holds came to: the holds after it, its summary, whether a layer differs, and
 * whether `repro-status` was pushed.
 */
export interface Pushed {
  readonly status: ReproStatus;
  readonly summary: string;
  readonly differs: boolean;
  readonly pushed: boolean;
}

/**
 * Pushes the holds after every comparison in `dir` as `repro-status`, and returns them with the
 * summary. A run that compared nothing pushes nothing, since clearing or keeping a hold must rest
 * on a comparison; its summary still names each layer with nothing stored, and the holds as they
 * were.
 */
export const pushHolds = async (
  dir: string,
  run: string,
  registry: Registry = GHCR,
): Promise<Pushed> => {
  const [compared, previous] = await Promise.all([readCompared(dir), readReproStatus(registry)]);
  const earlier = previous.flatMap((each) => each.holds);
  const differs = compared.some((entry) => entry.paths.length > NONE);
  if (!compared.some((entry) => entry.compared)) {
    const kept = { at: new Date().toISOString(), holds: earlier, run };
    return { differs, pushed: false, status: kept, summary: summaryOf(compared, kept) };
  }
  const status = { at: new Date().toISOString(), holds: nextHolds(earlier, compared, run), run };
  await pushReproStatus(status, registry);
  return { differs, pushed: true, status, summary: summaryOf(compared, status) };
};

/** Where `reportHolds` reads the comparisons and writes the summary, and the run it names. */
export interface HoldsReport {
  /** The directory of the comparisons, one file for each layer. */
  readonly compared: string;
  /** The job summary's file, appended to. */
  readonly summary: string;
  readonly run: string;
}

/**
 * Pushes the holds after the comparisons, writes their summary, and returns it. A run that
 * compared nothing, or in which a layer differs, is then refused; the summary is written first,
 * so that the job's summary names every layer either way.
 */
export const reportHolds = async (
  report: Readonly<HoldsReport>,
  registry: Registry = GHCR,
): Promise<string> => {
  const pushed = await pushHolds(report.compared, report.run, registry);
  await summarise(report.summary, pushed.summary);
  if (!pushed.pushed) {
    throw new RefusalError(
      `${report.compared} holds no comparison with a stored layer: the holds are left as they were\n${pushed.summary}`,
    );
  }
  if (pushed.differs) {
    throw new RefusalError(`the cold rebuild did not reproduce every layer\n${pushed.summary}`);
  }
  return pushed.summary;
};
