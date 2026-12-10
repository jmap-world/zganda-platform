// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { changed, dirWith, expectRefusal, removeDirs } from "./pins-support";
import { join } from "node:path/posix";
import { readBlocked } from "../src/blocked";

afterAll(removeDirs);

const ONE_ENTRY = `
[[blocked]]
platform = "windows-arm64"
component = "qtpdf"
reason = "Chromium's GN files do not build for Windows on Arm with this toolset"
since = "2026-12-10"
`;

/** Reads a directory holding the text as `blocked.toml`. */
const load = async (text: string): Promise<unknown> => {
  const dir = await dirWith({ "blocked.toml": text });
  const found = await readBlocked(join(dir, "blocked.toml"));
  return found;
};

test("readBlocked returns the one entry of a file", async () => {
  expect(await load(ONE_ENTRY)).toEqual([
    {
      component: "qtpdf",
      platform: "windows-arm64",
      reason: "Chromium's GN files do not build for Windows on Arm with this toolset",
      since: "2026-12-10",
    },
  ]);
});

test("readBlocked refuses an unknown key", async () => {
  await expectRefusal(load(`${ONE_ENTRY}until = "2027-01-01"\n`), ["windows-arm64", "until"]);
});

test("readBlocked refuses an unknown platform", async () => {
  await expectRefusal(load(changed(ONE_ENTRY, '"windows-arm64"', '"windows-x86"')), [
    "windows-x86",
    "windows-arm64",
  ]);
});

test("readBlocked refuses a `since` that is not a date", async () => {
  await expectRefusal(load(changed(ONE_ENTRY, '"2026-12-10"', '"last week"')), [
    "since",
    "last week",
  ]);
});

test("the repository's blocked.toml blocks nothing", async () => {
  expect(await readBlocked(join(import.meta.dir, "..", "blocked.toml"))).toEqual([]);
});
