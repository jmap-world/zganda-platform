// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { COMPILERS, LINUX_RECORDS, META, PINS } from "./sbom-fixture";
import { expect, test } from "bun:test";
import { nodesOf, propertiesOf } from "./sbom-support";
import { ENVIRONMENT_KEYS } from "../src/identity";
import { RUNTIME_OPTIONS } from "../src/recipes/llvm-runtimes";
import { baselineOf } from "../src/layers";
import { modelFrom } from "../src/sbom/model";
import { sumOf } from "./pins-support";
import { toCycloneDx } from "../src/sbom/cyclonedx";
import { toSpdx } from "../src/sbom/spdx";

const MODEL = modelFrom(LINUX_RECORDS, PINS, META);
const CDX = toCycloneDx(MODEL);
const SPDX = toSpdx(MODEL);
const FIRST = 0;
const ONE = 1;
const RUNTIMES = "toolchain/llvm-runtimes@23.1.5";
const MEDIA_ARCHIVE = `media-${META.variant}.tar.gz`;

test("modelFrom lists the Linux LLVM runtimes as a library built from LLVM's source", () => {
  const runtimes = MODEL.components.find((component) => component.ref === RUNTIMES);
  expect(runtimes).toMatchObject({
    kind: "library",
    options: RUNTIME_OPTIONS,
    purl: "pkg:generic/llvm@23.1.5",
    sha256: sumOf("1"),
  });
  const properties = MODEL.components
    .filter((component) => component.ref === RUNTIMES)
    .flatMap((component) => component.properties);
  expect(properties.map((property) => property.value).join(",")).toContain("libc++");
});

test("modelFrom lists no runtimes for a toolchain built for macOS", () => {
  const macos = baselineOf("macos-arm64").id;
  const records = LINUX_RECORDS.slice(FIRST, ONE).map((toolchain) =>
    Object.assign(globalThis.structuredClone(toolchain), {
      environment: { [ENVIRONMENT_KEYS.variant]: macos },
      key: "macos-arm64",
    }),
  );
  const refs = modelFrom(records, PINS, META).components.map((component) => component.ref);
  expect(refs).toEqual(["toolchain/llvm@23.1.5"]);
});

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
