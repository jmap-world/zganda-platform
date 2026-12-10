// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { RefusalError } from "../src/lib";
import { addedBinaries } from "../src/checks/layer-binaries";
import { file } from "bun";
import { join } from "node:path/posix";
import { linkedFormatOf } from "../src/checks/binary-format";
import { tmpdir } from "node:os";

const HEADER_BYTES = 64;
const made = await mkdtemp(join(tmpdir(), "binary-format-test-"));
const root = await realpath(made);

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A file of `HEADER_BYTES` bytes that starts with `start`, one byte a character, then zeros. */
const headerFile = async (name: string, start: string): Promise<string> => {
  const bytes = Buffer.alloc(HEADER_BYTES);
  bytes.write(start, "latin1");
  const path = join(root, name);
  await writeFile(path, bytes);
  return path;
};

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

// The big-endian magics of a universal Mach-O file, 32-bit and 64-bit, and a count of two.
const FAT = "\u00CA\u00FE\u00BA\u00BE";
const FAT_64 = "\u00CA\u00FE\u00BA\u00BF";
const TWO_ARCHITECTURES = "\u0000\u0000\u0000\u0002";
// A Java class file shares the magic; its minor version 0 and major version 65 follow it.
const CLASS_VERSIONS = "\u0000\u0000\u0000\u0041";

test.each([
  ["fat", FAT],
  ["fat-64", FAT_64],
])("a universal Mach-O file (%s) is refused, naming it", async (name, magic) => {
  const path = await headerFile(name, `${magic}${TWO_ARCHITECTURES}`);
  const error = await rejection(linkedFormatOf(path));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(`${path} is a universal Mach-O file`);
});

test("a Java class file, which shares the universal magic, is not a binary", async () => {
  const path = await headerFile("Hello.class", `${FAT}${CLASS_VERSIONS}`);
  expect(await linkedFormatOf(path)).toBe("none");
});

test("a layer that adds a universal Mach-O file is refused, naming it", async () => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  const path = await headerFile("prefix-fat", `${FAT}${TWO_ARCHITECTURES}`);
  await writeFile(join(prefix, "tool"), await file(path).bytes());
  const error = await rejection(addedBinaries(prefix, new Map()));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(join(prefix, "tool"));
});
