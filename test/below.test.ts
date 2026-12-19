// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { artifactName, patternOf, unpackBelow } from "../src/below";
import { dirWith, expectRefusal, removeDirs, sumOf } from "./pins-support";
import { file, write } from "bun";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import { packLayer } from "../src/archive";

afterAll(removeDirs);

const EPOCH = 1_767_225_600;

const TOOLCHAIN = { identity: sumOf("a"), key: "windows-x64", layer: "toolchain" } as const;
const BASE = { identity: sumOf("b"), key: "windows-x64-debug", layer: "base" } as const;

test("an artifact is named after its layer, key and identity", () => {
  expect(artifactName(TOOLCHAIN)).toBe(`layer-toolchain-windows-x64-${sumOf("a")}`);
});

test("the download pattern of one layer is its name, without braces", () => {
  expect(patternOf([TOOLCHAIN])).toBe(artifactName(TOOLCHAIN));
});

test("the download pattern of several layers lists their names in braces", () => {
  expect(patternOf([TOOLCHAIN, BASE])).toBe(`{${artifactName(TOOLCHAIN)},${artifactName(BASE)}}`);
});

/**
 * The files of one artifact, downloaded beside every other artifact's into one directory: one
 * packed layer with one file, and its record.
 */
const artifactOf = async (
  artifacts: string,
  below: Readonly<{ layer: "toolchain" | "base"; key: string; identity: string }>,
  recorded: string,
): Promise<void> => {
  const staged = await dirWith({ [`${below.layer}.txt`]: `${below.layer}\n` });
  await mkdir(artifacts, { recursive: true });
  await packLayer({
    epoch: EPOCH,
    files: [`${below.layer}.txt`],
    layer: below.layer,
    out: join(artifacts, `${below.layer}-${below.key}.tar.gz`),
    prefix: staged,
  });
  await write(
    join(artifacts, `${below.layer}-${below.key}.record.json`),
    JSON.stringify({ identity: recorded, key: below.key, layer: below.layer }),
  );
};

/** A `below.json` beside the artifacts, and an empty prefix. */
const setUp = async (
  below: readonly Readonly<{ layer: string; key: string; identity: string }>[],
): Promise<{ belowFile: string; artifacts: string; prefix: string }> => {
  const root = await dirWith({ "below.json": JSON.stringify(below) });
  return {
    artifacts: join(root, "artifacts"),
    belowFile: join(root, "below.json"),
    prefix: join(root, "prefix"),
  };
};

test("unpack puts every layer below into the prefix, in order, with its record beside it", async () => {
  const where = await setUp([TOOLCHAIN, BASE]);
  await artifactOf(where.artifacts, TOOLCHAIN, TOOLCHAIN.identity);
  await artifactOf(where.artifacts, BASE, BASE.identity);
  expect(await unpackBelow(where.belowFile, where.artifacts, where.prefix)).toBe(
    "toolchain@windows-x64\nbase@windows-x64-debug",
  );
  expect(await file(join(where.prefix, "toolchain.txt")).text()).toBe("toolchain\n");
  expect(await file(join(where.prefix, "base.txt")).text()).toBe("base\n");
  const record: unknown = JSON.parse(
    await file(join(where.prefix, "base-windows-x64-debug.record.json")).text(),
  );
  expect(record).toMatchObject({ identity: BASE.identity });
});

test("unpack refuses a layer below that was not downloaded, and unpacks nothing", async () => {
  const where = await setUp([TOOLCHAIN, BASE]);
  await artifactOf(where.artifacts, TOOLCHAIN, TOOLCHAIN.identity);
  await expectRefusal(unpackBelow(where.belowFile, where.artifacts, where.prefix), [
    artifactName(BASE),
  ]);
  expect(await file(join(where.prefix, "toolchain.txt")).exists()).toBe(false);
});

test("unpack refuses a record of another identity, and unpacks nothing", async () => {
  const where = await setUp([TOOLCHAIN, BASE]);
  await artifactOf(where.artifacts, TOOLCHAIN, TOOLCHAIN.identity);
  await artifactOf(where.artifacts, BASE, sumOf("c"));
  await expectRefusal(unpackBelow(where.belowFile, where.artifacts, where.prefix), [
    "base@windows-x64-debug",
    BASE.identity,
  ]);
  expect(await file(join(where.prefix, "toolchain.txt")).exists()).toBe(false);
});

test("no layer below makes no pattern, since an empty one would download every artifact", () => {
  expect(() => patternOf([])).toThrow(RefusalError);
});

test("unpack reads one layer below from the same flat directory as several", async () => {
  const where = await setUp([TOOLCHAIN]);
  await artifactOf(where.artifacts, TOOLCHAIN, TOOLCHAIN.identity);
  expect(await unpackBelow(where.belowFile, where.artifacts, where.prefix)).toBe(
    "toolchain@windows-x64",
  );
  expect(await file(join(where.prefix, "toolchain.txt")).text()).toBe("toolchain\n");
});
