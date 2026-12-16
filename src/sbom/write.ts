// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** Writing both documents of a model, and refusing them unless every check passes. */

import { RefusalError, jsonText } from "../lib";
import { fetchSchemas, validateCycloneDx, validateSpdx } from "./validate";
import type { SbomModel } from "./common";
import { cisaGaps } from "./cisa";
import { disagreements } from "./agree";
import { join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import { readEnvironment } from "../pins";
import { toCycloneDx } from "./cyclonedx";
import { toSpdx } from "./spdx";
import { write } from "bun";

const NONE = 0;

/** The files the documents are written to, in the output directory. */
export const SBOM_FILES = { cyclonedx: "sbom.cdx.json", spdx: "sbom.spdx.json" } as const;

/** Refuses a list of problems that is not empty, naming each. */
const refuseAny = (problems: readonly string[], what: string): void => {
  if (problems.length > NONE) {
    throw new RefusalError(`${what}:\n  ${problems.join("\n  ")}`);
  }
};

/** Refuses two documents unless each holds every one of CISA's minimum elements and they agree. */
const checkDocuments = (cdx: object, spdx: object): void => {
  refuseAny(cisaGaps(cdx, "cyclonedx"), "the CycloneDX SBOM lacks CISA's minimum elements");
  refuseAny(cisaGaps(spdx, "spdx"), "the SPDX SBOM lacks CISA's minimum elements");
  refuseAny(disagreements(cdx, spdx), "the CycloneDX and SPDX SBOMs disagree");
};

/** Runs each format's validator on its document. */
const validate = async (cdxPath: string, spdxPath: string): Promise<void> => {
  const schemas = await fetchSchemas(await readEnvironment("pins"));
  await validateCycloneDx(cdxPath);
  await validateSpdx(spdxPath, schemas);
};

/**
 * Writes both documents of a model into `out`, then refuses them unless each holds every element
 * of CISA's minimum elements, they agree, and each passes its format's validator. The documents
 * are written first so that a refused one can be read.
 */
export const writeSboms = async (
  model: Readonly<SbomModel>,
  out: string,
): Promise<readonly string[]> => {
  const cdx = toCycloneDx(model);
  const spdx = toSpdx(model);
  const cdxPath = join(out, SBOM_FILES.cyclonedx);
  const spdxPath = join(out, SBOM_FILES.spdx);
  await mkdir(out, { recursive: true });
  await Promise.all([write(cdxPath, jsonText(cdx)), write(spdxPath, jsonText(spdx))]);
  checkDocuments(cdx, spdx);
  await validate(cdxPath, spdxPath);
  return [cdxPath, spdxPath];
};
