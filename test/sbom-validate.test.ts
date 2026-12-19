// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { MACOS_RECORDS, META, PINS } from "./sbom-fixture";
import { afterAll, expect, test } from "bun:test";
import { fetchSchemas, validateCycloneDx, validateSpdx } from "../src/sbom/validate";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path/posix";
import { messageOf } from "../src/lib";
import { modelFrom } from "../src/sbom/model";
import { readEnvironment } from "../src/pins";
import { rejection } from "./archive-support";
import { tmpdir } from "node:os";
import { toCycloneDx } from "../src/sbom/cyclonedx";
import { toSpdx } from "../src/sbom/spdx";
import { without } from "./sbom-support";
import { write } from "bun";
import { writeSboms } from "../src/sbom/write";

const MODEL = modelFrom(MACOS_RECORDS, PINS, META);
const VALIDATOR_TIMEOUT = 120_000;
const dir = await mkdtemp(join(tmpdir(), "sbom-test-"));
const schemas = await fetchSchemas(await readEnvironment("pins"));

afterAll(async () => {
  await rm(dir, { force: true, recursive: true });
});

/** Writes a document into the test's directory, and gives its path. */
const written = async (name: string, doc: object): Promise<string> => {
  const path = join(dir, name);
  await write(path, JSON.stringify(doc));
  return path;
};

test(
  "CycloneDX CLI accepts the CycloneDX document, and refuses it without bomFormat",
  async () => {
    const doc = toCycloneDx(MODEL);
    await validateCycloneDx(await written("good.cdx.json", doc));
    const bad = await written("bad.cdx.json", without(doc, ["bomFormat"]));
    const error = await rejection(validateCycloneDx(bad));
    expect(messageOf(error)).toContain("failed");
  },
  VALIDATOR_TIMEOUT,
);

test(
  "spdx3-validate accepts the SPDX document, and refuses it with a build of no type",
  async () => {
    const doc = toSpdx(MODEL);
    await validateSpdx(await written("good.spdx.json", doc), schemas);
    const untyped = without(doc, ["@graph", { type: "build_Build" }, "build_buildType"]);
    const bad = await written("bad.spdx.json", untyped);
    const error = await rejection(validateSpdx(bad, schemas));
    expect(messageOf(error)).toContain("failed");
  },
  VALIDATOR_TIMEOUT,
);

test(
  "writeSboms writes both documents, each checked and validated",
  async () => {
    const out = join(dir, "out");
    const paths = await writeSboms(MODEL, out);
    expect(paths).toEqual([join(out, "sbom.cdx.json"), join(out, "sbom.spdx.json")]);
  },
  VALIDATOR_TIMEOUT,
);
