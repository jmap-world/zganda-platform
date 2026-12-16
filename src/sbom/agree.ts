// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The check that the CycloneDX and SPDX documents of one model say the same of each component. */

import type { ComponentFacts } from "./common";
import { cycloneDxFacts } from "./cyclonedx";
import { spdxFacts } from "./spdx-read";

const COMPARED = ["name", "version", "sha256", "license", "purl"] as const;

type ByRef = Readonly<Map<string, ComponentFacts>>;

const byRef = (facts: readonly ComponentFacts[]): ByRef =>
  new Map(facts.map((found) => [found.ref, found]));

/** The refs of one document that the other does not list. */
const onlyIn = (from: ByRef, other: ByRef, format: string): string[] =>
  [...from.keys()]
    .filter((ref) => !other.has(ref))
    .map((ref) => `\`${ref}\` is only in the ${format} document`);

/** The facts of a component that the two documents give differently. */
const differing = (facts: Readonly<ComponentFacts>, twin: Readonly<ComponentFacts>): string[] =>
  COMPARED.filter((key) => facts[key] !== twin[key]).map(
    (key) =>
      `\`${facts.ref}\`: ${key} is \`${facts[key]}\` in CycloneDX and \`${twin[key]}\` in SPDX`,
  );

/**
 * Where the two documents differ: each component only one of them lists, and each name, version,
 * hash, licence or purl they give differently. Two documents written from one model give none.
 */
export const disagreements = (cdx: object, spdx: object): string[] => {
  const left = byRef(cycloneDxFacts(cdx));
  const right = byRef(spdxFacts(spdx));
  const changed = [...left.values()].flatMap((facts) => {
    const twin = right.get(facts.ref);
    if (!twin) {
      return [];
    }
    return differing(facts, twin);
  });
  return [...onlyIn(left, right, "CycloneDX"), ...onlyIn(right, left, "SPDX"), ...changed];
};
