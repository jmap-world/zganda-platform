// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { FIXTURE_SETS, READOBJ, fixtureOf } from "./readobj-support";
import { checkHardening, gnuPropertyFeatures } from "../src/checks/hardening";
import { describe, expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import process from "node:process";
import { variantById } from "../src/platform";

describe.each(FIXTURE_SETS)("$format", (set) => {
  test("the hardened fixture gives no findings", async () => {
    expect(await checkHardening(fixtureOf(set, "hardened"), set.variant, READOBJ)).toEqual([]);
  });

  test.each(set.checks)("the fixture without %s gives exactly that finding", async (check) => {
    const file = fixtureOf(set, `no-${check}`);
    expect(await checkHardening(file, set.variant, READOBJ)).toEqual([{ file, missing: check }]);
  });
});

test("an ASan variant does not look for fortification", async () => {
  const [elf] = FIXTURE_SETS;
  if (!elf) {
    throw new Error("no ELF fixtures");
  }
  const asan = variantById("linux-x64-asan");
  const found = await checkHardening(fixtureOf(elf, "no-fortify"), asan, READOBJ);
  expect(found.map((finding) => finding.missing)).not.toContain("fortify");
});

test("a file that is not an executable or a shared library is refused", async () => {
  const source = join(process.cwd(), "test/fixtures/bin/hello.c");
  const variant = variantById("linux-x64-release-x86-64-v2");
  const error = await checkHardening(source, variant, READOBJ).catch((error_: unknown) => error_);
  expect(error).toBeInstanceOf(RefusalError);
});

/** The fixtures of one format. */
const setOf = (format: string): (typeof FIXTURE_SETS)[number] => {
  const found = FIXTURE_SETS.find((set) => set.format === format);
  if (!found) {
    throw new Error(`no fixtures of ${format}`);
  }
  return found;
};

test("an arm64 ELF binary built without branch protection gives no finding", async () => {
  const set = setOf("elf-arm64");
  expect(await checkHardening(fixtureOf(set, "no-bti-pac"), set.variant, READOBJ)).toEqual([]);
});

test("the property note of an arm64 program without glibc's start files holds BTI and PAC", async () => {
  const set = setOf("elf-arm64");
  const features = await gnuPropertyFeatures(fixtureOf(set, "bti-start"), READOBJ);
  expect(features).toContain("BTI");
  expect(features).toContain("PAC");
});

test("the property note of the hardened x64 program holds IBT and SHSTK", async () => {
  const set = setOf("elf-x64");
  expect(await gnuPropertyFeatures(fixtureOf(set, "hardened"), READOBJ)).toEqual(["IBT", "SHSTK"]);
});
