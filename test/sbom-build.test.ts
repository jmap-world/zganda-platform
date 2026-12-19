// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { COMPILERS, MACOS_RECORDS, META, PINS } from "./sbom-fixture";
import { expect, test } from "bun:test";
import { nodesOf, propertiesOf } from "./sbom-support";
import { modelFrom } from "../src/sbom/model";
import { sumOf } from "./pins-support";
import { toCycloneDx } from "../src/sbom/cyclonedx";
import { toSpdx } from "../src/sbom/spdx";

const MODEL = modelFrom(MACOS_RECORDS, PINS, META);
const CDX = toCycloneDx(MODEL);
const SPDX = toSpdx(MODEL);
const MEDIA_ARCHIVE = `media-${META.variant}.tar.gz`;

test("toCycloneDx gives each build its layer archive as an output, with its SHA-256", () => {
  const reference = ["formulation", "workflows", "outputs", "resource", "externalReference"];
  expect(nodesOf(CDX, [...reference, "url"])).toContain(MEDIA_ARCHIVE);
  expect(nodesOf(CDX, [...reference, "hashes", "content"])).toContain(sumOf("a"));
});

test("toSpdx gives each build its layer archive as an output, with its SHA-256", () => {
  const graph = nodesOf(SPDX, ["@graph"]);
  const archive = graph.find((found) => nodesOf(found, ["name"]).includes(MEDIA_ARCHIVE));
  expect(archive).toMatchObject({
    type: "software_File",
    verifiedUsing: [{ algorithm: "sha256", hashValue: sumOf("a") }],
  });
  const outputs = graph.filter((found) =>
    nodesOf(found, ["relationshipType"]).includes("hasOutput"),
  );
  expect(outputs.flatMap((found) => nodesOf(found, ["to"]))).toContain(
    nodesOf(archive, ["spdxId"]).join(""),
  );
});

test("toCycloneDx lists in each build's environment the compilers that built it", () => {
  const properties = nodesOf(CDX, ["formulation", "workflows"]).flatMap((found) =>
    propertiesOf(found),
  );
  expect(properties).toContainEqual({
    name: "zganda-platform:environment:compiler:cc",
    value: COMPILERS.cc,
  });
});
