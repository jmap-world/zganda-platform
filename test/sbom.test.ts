// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  FFMPEG_OMITTED,
  LINUX_RECORDS,
  META,
  MSVC,
  PINS,
  WINDOWS_META,
  WINDOWS_RECORDS,
} from "./sbom-fixture";
import { componentWithRef, nodesOf, propertiesOf, withValue, without } from "./sbom-support";
import { cycloneDxFacts, toCycloneDx } from "../src/sbom/cyclonedx";
import { expect, test } from "bun:test";
import { disagreements } from "../src/sbom/agree";
import { modelFrom } from "../src/sbom/model";
import { recordFrom } from "../src/sbom/records";
import { spdxFacts } from "../src/sbom/spdx-read";
import { sumOf } from "./pins-support";
import { toSpdx } from "../src/sbom/spdx";

const MODEL = modelFrom(LINUX_RECORDS, PINS, META);
const CDX = toCycloneDx(MODEL);
const SPDX = toSpdx(MODEL);
const FFMPEG = "media/ffmpeg@9.0.3";
const PATCH = "patches/ffmpeg/0001-flags.patch";
const ONE = 1;

/** Whether some value's JSON holds a text. */
const mentions = (values: readonly unknown[], text: string): boolean =>
  values.some((found) => JSON.stringify(found).includes(text));

test("modelFrom gives one component per pin each record lists, with the time it is given", () => {
  const refs = MODEL.components.map((component) => component.ref);
  expect(refs).toEqual([
    "toolchain/llvm@23.1.5",
    "toolchain/llvm-runtimes@23.1.5",
    "qt-tools-base/qtbase@6.12.1",
    "qt-base/qtbase@6.12.1",
    FFMPEG,
    "dictionaries/dictionaries@26.8.2.2",
  ]);
  expect(new Set(refs).size).toBe(refs.length);
  expect(MODEL.timestamp).toBe(META.timestamp);
});

test("modelFrom takes each kind from its layer's scope, the Linux LLVM runtimes a library", () => {
  expect(MODEL.components.map((component) => component.kind)).toEqual([
    "tool",
    "library",
    "tool",
    "library",
    "library",
    "data",
  ]);
});

test("modelFrom refuses a record of a version the pins do not hold", () => {
  const stale = WINDOWS_RECORDS.map((record) =>
    Object.assign(globalThis.structuredClone(record), {
      components: record.components.map((built) =>
        Object.assign(globalThis.structuredClone(built), { version: "8.0" }),
      ),
    }),
  );
  expect(() => modelFrom(stale, PINS, WINDOWS_META)).toThrow("the pin is 9.0.3");
});

test("modelFrom refuses a timestamp that is not UTC to the second", () => {
  const meta = Object.assign(globalThis.structuredClone(META), {
    timestamp: "2026-12-16T12:00:00.5Z",
  });
  expect(() => modelFrom(LINUX_RECORDS, PINS, meta)).toThrow("is not UTC to the second");
});

test("toCycloneDx writes CycloneDX 1.7", () => {
  expect(CDX).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.7" });
});

test("toCycloneDx gives each patch its file in pedigree and its sha256 as a property", () => {
  const ffmpeg = componentWithRef(CDX, FFMPEG);
  expect(ffmpeg).toMatchObject({ pedigree: { patches: [{ diff: { url: PATCH } }] } });
  expect(propertiesOf(ffmpeg)).toContainEqual({
    name: "zganda-platform:patch-sha256",
    value: `${sumOf("4")}  ${PATCH}`,
  });
});

test("toCycloneDx lists in formulation each component's options and its build's flags, by bom-ref", () => {
  const tasks = nodesOf(CDX, ["formulation", "workflows", "tasks"]);
  const task = tasks.find((found) => mentions([found], `"ref":"${FFMPEG}"`));
  expect(propertiesOf(task)).toContainEqual({
    name: "zganda-platform:option",
    value: "--enable-demuxer=mov",
  });
  const workflows = nodesOf(CDX, ["formulation", "workflows"]);
  expect(workflows.flatMap((found) => propertiesOf(found))).toContainEqual({
    name: "zganda-platform:ldflags",
    value: "-fuse-ld=lld",
  });
});

test("toCycloneDx lists in formulation the MSVC versions a Windows build recorded", () => {
  const windows = toCycloneDx(modelFrom(WINDOWS_RECORDS, PINS, WINDOWS_META));
  const values = nodesOf(windows, ["formulation", "workflows", "properties", "value"]);
  for (const version of [MSVC.toolset, MSVC.sdk, MSVC.fullVersion]) {
    expect(values).toContain(version);
  }
});

test("toCycloneDx lists in formulation each apt package a Linux build installed, as pkg:deb", () => {
  const purls = nodesOf(CDX, ["formulation", "components", "purl"]);
  expect(purls).toContain(
    "pkg:deb/ubuntu/libc6-dev@2.39-0ubuntu8.4?arch=amd64&distro=ubuntu-24.04",
  );
});

test("toCycloneDx states each feature FFmpeg leaves out as not affected, its code not present", () => {
  const statements = nodesOf(CDX, ["vulnerabilities"]);
  expect(statements).toHaveLength(FFMPEG_OMITTED.length);
  for (const statement of statements) {
    expect(statement).toMatchObject({
      affects: [{ ref: FFMPEG }],
      analysis: { justification: "code_not_present", state: "not_affected" },
    });
  }
});

test("toCycloneDx lists the decoders, demuxers and parsers FFmpeg's options enable, in SPDX too", () => {
  expect(propertiesOf(componentWithRef(CDX, FFMPEG))).toContainEqual({
    name: "zganda-platform:enabled-decoder",
    value: "h264,vp9",
  });
  const statements = nodesOf(SPDX, ["@graph", "statement"]);
  for (const kind of ["decoder=h264,vp9", "demuxer=mov", "parser=h264"]) {
    expect(statements).toContain(`zganda-platform:enabled-${kind}`);
  }
});

test("toSpdx gives every component the name, version, hash, licence and purl CycloneDX does", () => {
  expect(spdxFacts(SPDX)).toEqual(cycloneDxFacts(CDX));
  expect(disagreements(CDX, SPDX)).toEqual([]);
});

test("toSpdx records each apt package on its build, as pkg:deb", () => {
  expect(nodesOf(SPDX, ["@graph", "build_environment", "value"])).toContain(
    "pkg:deb/ubuntu/libva-dev@2.20.0-2build1?arch=amd64&distro=ubuntu-24.04",
  );
});

test("toSpdx records the dictionaries' licence as not asserted", () => {
  const dictionaries = spdxFacts(SPDX).find((found) => found.name === "dictionaries");
  expect(dictionaries).toMatchObject({ license: "NOASSERTION" });
});

test("disagreements names a component whose version differs", () => {
  const first = nodesOf(SPDX, ["@graph"]).find(
    (found) => nodesOf(found, ["software_packageVersion"]).join("") === "23.1.5",
  );
  const spdxId = nodesOf(first, ["spdxId"]).join("");
  const older = withValue(SPDX, ["@graph", { spdxId }, "software_packageVersion"], "0");
  const found = disagreements(CDX, older);
  expect(found).toHaveLength(ONE);
  expect(found.join("")).toContain("toolchain/llvm@23.1.5");
  expect(found.join("")).toContain("version");
});

test("recordFrom reads back a record as the build wrote it, and refuses one without a field", () => {
  for (const record of LINUX_RECORDS) {
    const text = JSON.stringify(record);
    const parsed: unknown = JSON.parse(text);
    expect(recordFrom(parsed, "record")).toEqual(record);
  }
  const [first] = LINUX_RECORDS;
  const partial = without(first ?? {}, ["identity"]);
  expect(() => recordFrom(partial, "record.json")).toThrow("record.json has no `identity`");
});
