// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { FIXTURE_SETS, READOBJ, fixtureOf } from "./readobj-support";
import { describe, expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { checkHardening } from "../src/checks/hardening";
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

test("a file that is not an executable or a shared library is refused", async () => {
  const source = join(process.cwd(), "test/fixtures/bin/hello.c");
  const variant = variantById("windows-x64-release-x86-64-v2");
  const error = await checkHardening(source, variant, READOBJ).catch((error_: unknown) => error_);
  expect(error).toBeInstanceOf(RefusalError);
});
