// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { request, writeFiles } from "./archive-support";
import { compareArchives } from "../src/compare";
import { join } from "node:path/posix";
import { packLayer } from "../src/archive";
import { tmpdir } from "node:os";

/** The tests' own directory: archive-support's is removed by the test file that owns it. */
const root = await mkdtemp(join(tmpdir(), "compare-test-"));

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

const FILES: Readonly<Record<string, string>> = {
  "include/demo.h": "#pragma once\n",
  "lib/libdemo.a": "!<arch>\nnot really\n",
  "share/données/Ü.txt": "Unicode name\n",
};

/** The archive `packLayer` makes of the files, each built anew in its own directory. */
const packed = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  const prefix = join(dir, "prefix");
  await writeFiles(prefix, files);
  const out = join(dir, "base-linux-x64.tar.gz");
  await packLayer(request(prefix, Object.keys(files), out));
  return out;
};

test("two archives of the same files do not differ", async () => {
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(FILES)]);
  expect(await compareArchives(published, rebuilt)).toEqual([]);
});

test("a file whose bytes changed is named", async () => {
  const changed = Object.fromEntries([
    ...Object.entries(FILES),
    ["lib/libdemo.a", "!<arch>\nanother build\n"],
  ]);
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(changed)]);
  expect(await compareArchives(published, rebuilt)).toEqual(["lib/libdemo.a"]);
});

test("a file in one archive only is named, whichever archive holds it", async () => {
  const more = Object.fromEntries([...Object.entries(FILES), ["lib/extra.o", "object\n"]]);
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(more)]);
  expect(await compareArchives(published, rebuilt)).toEqual(["lib/extra.o"]);
  expect(await compareArchives(rebuilt, published)).toEqual(["lib/extra.o"]);
});
