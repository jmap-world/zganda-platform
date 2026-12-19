// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The one record both SBOMs are written from: the components of a variant's layers, read from
 * the pin table and the layers' build records, never by scanning what was built.
 *
 * Usage: bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>
 *
 * It writes `sbom.cdx.json` and `sbom.spdx.json` into `out`, and fails unless both documents hold
 * every element of CISA's minimum elements, agree with each other, and pass their validators.
 */

import { type Component, readPins } from "../pins";
import { RefusalError, messageOf, run } from "../lib";
import { type SbomBuild, type SbomComponent, type SbomModel, subjectRef } from "./common";
import type { LayerRecord } from "../build-layer";
import { archiveName } from "../build-inputs";
import { componentsOf } from "./components";
import { parseArgs } from "node:util";
import process from "node:process";
import { readRecords } from "./records";
import { writeSboms } from "./write";

export type { SbomBuild, SbomComponent, SbomModel, SbomProperty } from "./common";

/** The SBOM's author, and the platform's producer. */
const AUTHOR = "The zganda project";
const TOOL_NAME = "zganda-platform sbom";
const SUBJECT_NAME = "zganda-platform";

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
/** The prefix of a compiler's key in a build's environment. */
const COMPILER_KEY_PREFIX = "compiler:";

/**
 * The environment a build ran in, as its record gives it, and the compilers that built it, each
 * as the version it reports.
 */
const environmentOf = (record: Readonly<LayerRecord>): Record<string, string> => {
  const { environment, tools } = record;
  const kept = Object.keys(environment).map((key) => [key, environment[key] ?? ""] as const);
  const compilers = Object.keys(tools).map(
    (key) => [`${COMPILER_KEY_PREFIX}${key}`, tools[key] ?? ""] as const,
  );
  return Object.fromEntries([...kept, ...compilers]);
};

/** One layer's build: the archive it packed, what it built, and what it ran with. */
const buildOf = (
  record: Readonly<LayerRecord>,
  components: readonly SbomComponent[],
): SbomBuild => ({
  archive: { file: archiveName(record.layer, record.key), sha256: record.archiveSha256 },
  components: components
    .filter((component) => component.layer === record.layer)
    .map((component) => component.ref),
  environment: environmentOf(record),
  flags: record.flags,
  identity: record.identity,
  layer: record.layer,
  ref: `${record.layer}@${record.key}`,
});

/** Refuses two components, or two builds, with one ref. */
const checkUnique = (refs: readonly string[]): void => {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref)) {
      throw new RefusalError(`\`${ref}\` is recorded twice; give each layer's record once`);
    }
    seen.add(ref);
  }
};

/**
 * The SBOM of a variant: one component for each pin each layer's record lists, with what the pin
 * says of it and what the record says its build used. A record must come from the same pins.
 */
export const modelFrom = (
  records: readonly LayerRecord[],
  pins: readonly Component[],
  meta: Readonly<{ variant: string; version: string; timestamp: string }>,
): SbomModel => {
  if (!TIMESTAMP.test(meta.timestamp)) {
    throw new RefusalError(
      `timestamp \`${meta.timestamp}\` is not UTC to the second, as YYYY-MM-DDTHH:MM:SSZ`,
    );
  }
  const components = records.flatMap((record) => componentsOf(record, pins));
  const builds = records.map((record) => buildOf(record, components));
  checkUnique(components.map((component) => component.ref));
  checkUnique(builds.map((build) => build.ref));
  const subject = { name: SUBJECT_NAME, variant: meta.variant, version: meta.version } as const;
  const whole = subjectRef({ subject });
  return {
    author: AUTHOR,
    builds,
    components,
    generationContext: "build",
    producer: AUTHOR,
    relationships: components.map((component) => [whole, component.ref] as const),
    subject,
    timestamp: meta.timestamp,
    tool: { name: TOOL_NAME, version: meta.version },
  };
};

const USAGE = "usage: bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>";
/** `YYYY-MM-DDTHH:MM:SS`, the part of an ISO 8601 time the SBOM keeps. */
const TIME_START = 0;
const SECONDS_END = 19;
const FIRST_ARGUMENT = 2;
const FAILURE = 1;

/** The current time, to the second. */
const now = (): string => `${new Date().toISOString().slice(TIME_START, SECONDS_END)}Z`;

const main = async (args: readonly string[]): Promise<string> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      out: { type: "string" },
      records: { type: "string" },
      variant: { type: "string" },
    },
  });
  const { out, records, variant } = values;
  if (typeof variant !== "string" || typeof records !== "string" || typeof out !== "string") {
    throw new RefusalError(USAGE);
  }
  const [layerRecords, pins, commit] = await Promise.all([
    readRecords(variant, records),
    readPins("pins", { forBuild: true }),
    run(["git", "rev-parse", "HEAD"]),
  ]);
  const model = modelFrom(layerRecords, pins, {
    timestamp: now(),
    variant,
    version: commit.trim(),
  });
  const paths = await writeSboms(model, out);
  return paths.join("\n");
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await main(process.argv.slice(FIRST_ARGUMENT))}\n`);
  } catch (error) {
    process.stderr.write(`sbom: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
