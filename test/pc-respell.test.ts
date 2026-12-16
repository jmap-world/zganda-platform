// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { respellPc, respellPcFiles } from "../src/layers/base-relocate";
import { BUILD_PATHS } from "../src/build-paths";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const WINDOWS = BUILD_PATHS.windows.prefix;
const LONG = "C:/Program Files/zganda-platform";
const LINUX = BUILD_PATHS.linux.prefix;

/** A pkg-config file as CMake writes it for a library installed in `prefix`. */
const pcOf = (prefix: string): string =>
  [
    `prefix=${prefix}`,
    `libdir=${prefix}/lib`,
    "",
    "Name: freetype2",
    `Cflags: -I${prefix}/include/freetype2`,
    `Libs: -L${prefix}/lib -lfreetype`,
    "",
  ].join("\n");

const made = await mkdtemp(join(tmpdir(), "pc-respell-"));
const root = made.replaceAll("\\", "/");
afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

test("a pkg-config file that names the Windows prefix by its long name names it by its short one", () => {
  const respelled = respellPc(pcOf(LONG), WINDOWS);
  expect(respelled).toBe(pcOf(WINDOWS));
  expect(respelled).not.toContain(" Files");
});

test("each drive spelling of the long name is rewritten", () => {
  const text = `a=c:/Program Files/zganda-platform/lib\nb=/c/Program Files/zganda-platform/lib\n`;
  expect(respellPc(text, WINDOWS)).toBe(`a=${WINDOWS}/lib\nb=${WINDOWS}/lib\n`);
});

test("a path outside the prefix that merely starts like it is left alone", () => {
  const text = "Libs: -LC:/Program Files (x86)/other/lib\n";
  expect(respellPc(text, WINDOWS)).toBe(text);
});

test("a pkg-config file of a prefix with one name is left as it is", () => {
  expect(respellPc(pcOf(LINUX), LINUX)).toBe(pcOf(LINUX));
});

const DIRS = ["lib/pkgconfig", "share/pkgconfig", "lib/cmake"];
const FILES = ["lib/pkgconfig/freetype2.pc", "share/pkgconfig/shared.pc", "lib/cmake/other.txt"];

/** A prefix directory holding `FILES`, each a pkg-config file naming the long name. */
const plantedPrefix = async (): Promise<string> => {
  const dir = join(root, "prefix");
  await Promise.all(
    DIRS.map(async (sub) => {
      await mkdir(join(dir, sub), { recursive: true });
    }),
  );
  await Promise.all(
    FILES.map(async (path) => {
      await writeFile(join(dir, path), pcOf(LONG));
    }),
  );
  return dir;
};

test("the pkg-config files installed in the prefix are rewritten, and no other file", async () => {
  const dir = await plantedPrefix();
  await respellPcFiles(dir, WINDOWS);
  const texts = await Promise.all(
    FILES.map(async (path) => {
      const text = await readFile(join(dir, path), "utf8");
      return text;
    }),
  );
  expect(texts).toEqual([pcOf(WINDOWS), pcOf(WINDOWS), pcOf(LONG)]);
});
