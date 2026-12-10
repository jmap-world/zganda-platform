// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LIBTOOL_ARCHIVE, findBuildPaths } from "../src/checks/relocatable";
import { afterAll, expect, test } from "bun:test";
import { dirname, join } from "node:path/posix";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const BUILD_PREFIX = "/__w/build/prefix";
const OTHER_NEEDLE = "/Users/runner/work";
const SNIFF_BYTES = 8192;

const made = await mkdtemp(join(tmpdir(), "relocatable-test-"));
const root = await realpath(made);

afterAll(async () => {
  await rm(root, { recursive: true });
});

/** A fresh prefix holding the files, by path relative to it. */
const prefixWith = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const prefix = await mkdtemp(join(root, "case-"));
  await Promise.all(
    Object.entries(files).map(async ([path, content]: readonly [string, string]) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await writeFile(join(prefix, path), content);
    }),
  );
  return prefix;
};

test.each([
  ["lib/pkgconfig/demo.pc", `prefix=${BUILD_PREFIX}\nlibdir=/opt/lib\n`],
  ["lib/Qt6Core.prl", `QMAKE_PRL_LIBS = ${BUILD_PREFIX}/lib/libz.a\n`],
  ["lib/cmake/Demo/DemoTargets.cmake", `set(_IMPORT_PREFIX "${BUILD_PREFIX}")\n`],
  ["bin/qt.conf", `[Paths]\nPrefix=${BUILD_PREFIX}\n`],
])("a %s that names the build prefix is reported", async (path, content) => {
  const prefix = await prefixWith({ "lib/clean.pc": "prefix=/opt/demo\n", [path]: content });
  expect(await findBuildPaths(prefix, [BUILD_PREFIX])).toEqual([
    { file: path, needle: BUILD_PREFIX },
  ]);
});

test("each needle a text file holds is reported once, with files sorted", async () => {
  const prefix = await prefixWith({
    "a.pc": `${OTHER_NEEDLE}\n`,
    "b.cmake": `${BUILD_PREFIX} ${BUILD_PREFIX} ${OTHER_NEEDLE}\n`,
  });
  expect(await findBuildPaths(prefix, [BUILD_PREFIX, OTHER_NEEDLE])).toEqual([
    { file: "a.pc", needle: OTHER_NEEDLE },
    { file: "b.cmake", needle: BUILD_PREFIX },
    { file: "b.cmake", needle: OTHER_NEEDLE },
  ]);
});

test("the build prefix inside a binary file is not reported", async () => {
  const binary = `\u007FELF\u0000${"A".repeat(SNIFF_BYTES)}${BUILD_PREFIX}\n`;
  const prefix = await prefixWith({ "lib/libdemo.a": binary });
  expect(await findBuildPaths(prefix, [BUILD_PREFIX])).toEqual([]);
});

test("a NUL past the first 8 KiB does not make a text file binary", async () => {
  const head = `prefix=${BUILD_PREFIX}\n`.padEnd(SNIFF_BYTES, "#");
  const prefix = await prefixWith({ "lib/pkgconfig/late.pc": `${head}\u0000` });
  expect(await findBuildPaths(prefix, [BUILD_PREFIX])).toEqual([
    { file: "lib/pkgconfig/late.pc", needle: BUILD_PREFIX },
  ]);
});

test("a .la file is reported whatever it contains", async () => {
  const prefix = await prefixWith({ "lib/libdemo.la": "# nothing of the build here\n" });
  expect(await findBuildPaths(prefix, [BUILD_PREFIX])).toEqual([
    { file: "lib/libdemo.la", needle: LIBTOOL_ARCHIVE },
  ]);
});

test("a file of a layer below is not searched: each layer answers for its own files", async () => {
  const prefix = await prefixWith({
    "lib/pkgconfig/own.pc": `prefix=${BUILD_PREFIX}\n`,
    "toolchain-demo.record.json": `{ "cc": "${BUILD_PREFIX}/bin/clang" }\n`,
  });
  const below = new Map([["toolchain-demo.record.json", "sum"]]);
  expect(await findBuildPaths(prefix, [BUILD_PREFIX], below)).toEqual([
    { file: "lib/pkgconfig/own.pc", needle: BUILD_PREFIX },
  ]);
});
