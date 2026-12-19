// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CISA_ELEMENTS, cisaGaps } from "../src/sbom/cisa";
import { MACOS_RECORDS, META, PINS } from "./sbom-fixture";
import { cycloneDxRemovals, spdxRemovals } from "./sbom-removals";
import { expect, test } from "bun:test";
import { componentPackages } from "../src/sbom/spdx-read";
import { file } from "bun";
import { modelFrom } from "../src/sbom/model";
import { textAt } from "../src/sbom/json";
import { toCycloneDx } from "../src/sbom/cyclonedx";
import { toSpdx } from "../src/sbom/spdx";
import { without } from "./sbom-support";

const MODEL = modelFrom(MACOS_RECORDS, PINS, META);
const REF = "toolchain/llvm@23.1.5";
const [LLVM] = componentPackages(toSpdx(MODEL));
const DOCUMENTS = {
  cyclonedx: { doc: toCycloneDx(MODEL), removals: cycloneDxRemovals(REF) },
  spdx: { doc: toSpdx(MODEL), removals: spdxRemovals(textAt(LLVM, "spdxId")) },
} as const;
/** A row of the mapping table: its first cell names an element. */
const ROW = /^\| (?<element>(?:SBOM|Component) [^|]+?) \|/u;

test("cisaGaps finds none in either document", () => {
  expect(cisaGaps(DOCUMENTS.cyclonedx.doc, "cyclonedx")).toEqual([]);
  expect(cisaGaps(DOCUMENTS.spdx.doc, "spdx")).toEqual([]);
});

test("docs/SBOM.md maps every element cisaGaps knows, in the same order", async () => {
  const text = await file("docs/SBOM.md").text();
  const rows = text.split("\n").flatMap((line) => {
    const match = ROW.exec(line);
    if (match === null) {
      return [];
    }
    const { element = "" } = match.groups ?? {};
    return [element];
  });
  expect(rows).toEqual(CISA_ELEMENTS.map((element) => element.name));
});

/** The gap cisaGaps reports for an element: its name, and the component it is missing from. */
const gapOf = (element: (typeof CISA_ELEMENTS)[number]): string => {
  if (element.scope === "component") {
    return `${element.name}: ${REF}`;
  }
  return element.name;
};

const IN_DOCUMENT = CISA_ELEMENTS.filter((element) => element.scope !== "outside");

for (const format of ["cyclonedx", "spdx"] as const) {
  for (const element of IN_DOCUMENT) {
    test(`cisaGaps names ${element.name} when it is taken out of the ${format} document`, () => {
      const { doc, removals } = DOCUMENTS[format];
      let lacking = doc;
      for (const path of removals[element.name] ?? []) {
        lacking = without(lacking, path);
      }
      expect(cisaGaps(lacking, format)).toContain(gapOf(element));
    });
  }
}
