// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Compared,
  nextHolds,
  pushHolds,
  reportHolds,
  writeCompared,
} from "../src/publish/cold";
import { afterAll, expect, test } from "bun:test";
import { layout, removeRoot } from "./oci-support";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { pushReproStatus, readReproStatus } from "../src/publish/status";
import { request, writeFiles } from "./archive-support";
import { Buffer } from "node:buffer";
import type { Hold } from "../src/publish";
import { compareArchives } from "../src/compare";
import { expectRefusal } from "./pins-support";
import { join } from "node:path/posix";
import { packLayer } from "../src/archive";
import { tmpdir } from "node:os";

/** The tests' own directory: archive-support's is removed by the test file that owns it. */
const root = await mkdtemp(join(tmpdir(), "compare-test-"));

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
  await removeRoot();
});

const FILES: Readonly<Record<string, string>> = {
  "include/demo.h": "#pragma once\n",
  "lib/libdemo.a": "!<arch>\nnot really\n",
  "share/données/Ü.txt": "Unicode name\n",
};

const BASE = { key: "windows-x64-release-x86-64-v2", layer: "base" };

/** The archive `packLayer` makes of the files, each built anew in its own directory. */
const packed = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  const prefix = join(dir, "prefix");
  await writeFiles(prefix, files);
  const out = join(dir, "base-windows-x64.tar.gz");
  await packLayer(request(prefix, Object.keys(files), out));
  return out;
};

test("two archives of the same files do not differ", async () => {
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(FILES)]);
  expect(await compareArchives(published, rebuilt, BASE)).toEqual([]);
});

test("a file whose bytes changed is named", async () => {
  const changed = Object.fromEntries([
    ...Object.entries(FILES),
    ["lib/libdemo.a", "!<arch>\nanother build\n"],
  ]);
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(changed)]);
  expect(await compareArchives(published, rebuilt, BASE)).toEqual(["lib/libdemo.a"]);
});

test("a file in one archive only is named, whichever archive holds it", async () => {
  const more = Object.fromEntries([...Object.entries(FILES), ["lib/extra.o", "object\n"]]);
  const [published, rebuilt] = await Promise.all([packed(FILES), packed(more)]);
  expect(await compareArchives(published, rebuilt, BASE)).toEqual(["lib/extra.o"]);
  expect(await compareArchives(rebuilt, published, BASE)).toEqual(["lib/extra.o"]);
});

const ARM64_MEDIA = { key: "windows-arm64-release-armv8-a", layer: "media" };
const X64_MEDIA = { key: "windows-x64-release-x86-64-v2", layer: "media" };
const ARM64_MACHINE = 0xaa_64;
const COFF_HEADER = 20;
const COFF_STAMP_AT = 4;
const AR_NAME = 16;
const AR_DATE = 12;
const AR_ID = 6;
const AR_MODE = 8;
const AR_SIZE = 10;
const EVEN = 2;
const FIRST_STAMP = 1_765_000_000;
const LATER_STAMP = 1_765_000_123;

/** The time stamps and code of a layer's two arm64 objects: one in a library, one loose. */
interface Objects {
  readonly inLibrary: number;
  readonly loose: number;
  readonly code: string;
}

/** An arm64 COFF object as armasm64 writes one: its file header, then some code. */
const coffObject = (stamp: number, code: string): Buffer => {
  const header = Buffer.alloc(COFF_HEADER);
  header.writeUInt16LE(ARM64_MACHINE);
  header.writeUInt32LE(stamp, COFF_STAMP_AT);
  return Buffer.concat([header, Buffer.from(code)]);
};

const field = (text: string, width: number): string => text.padEnd(width, " ");

/** An `ar` archive of one object, as MSVC's librarian writes a `.lib`. */
const library = (stamp: number, code: string): Buffer => {
  const member = coffObject(stamp, code);
  const header = [
    field("sad.o/", AR_NAME),
    field("0", AR_DATE),
    field("0", AR_ID),
    field("0", AR_ID),
    field("644", AR_MODE),
    field(String(member.length), AR_SIZE),
    "`\n",
  ].join("");
  const padding = Buffer.alloc(member.length % EVEN);
  return Buffer.concat([Buffer.from("!<arch>\n"), Buffer.from(header), member, padding]);
};

/** The archive of a layer holding one library and one loose object. */
const packedObjects = async (objects: Readonly<Objects>): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  const prefix = join(dir, "prefix");
  await mkdir(join(prefix, "lib"), { recursive: true });
  await writeFile(join(prefix, "lib/avcodec.lib"), library(objects.inLibrary, objects.code));
  await writeFile(join(prefix, "lib/sad.obj"), coffObject(objects.loose, objects.code));
  const out = join(dir, "media.tar.gz");
  await packLayer(request(prefix, ["lib/avcodec.lib", "lib/sad.obj"], out));
  return out;
};

const FIRST: Objects = { code: "code", inLibrary: FIRST_STAMP, loose: FIRST_STAMP };

test("in the Windows on Arm media layer, objects that differ only in their time stamp match", async () => {
  const later: Objects = { code: "code", inLibrary: LATER_STAMP, loose: LATER_STAMP };
  const [published, rebuilt] = await Promise.all([packedObjects(FIRST), packedObjects(later)]);
  expect(await compareArchives(published, rebuilt, ARM64_MEDIA)).toEqual([]);
});

test("in the Windows on Arm media layer, any other byte that differs is named", async () => {
  const changed: Objects = { code: "edoc", inLibrary: LATER_STAMP, loose: LATER_STAMP };
  const [published, rebuilt] = await Promise.all([packedObjects(FIRST), packedObjects(changed)]);
  expect(await compareArchives(published, rebuilt, ARM64_MEDIA)).toEqual([
    "lib/avcodec.lib",
    "lib/sad.obj",
  ]);
});

test("in any other layer, a time stamp that differs is named", async () => {
  const later: Objects = { code: "code", inLibrary: LATER_STAMP, loose: FIRST_STAMP };
  const [published, rebuilt] = await Promise.all([packedObjects(FIRST), packedObjects(later)]);
  expect(await compareArchives(published, rebuilt, X64_MEDIA)).toEqual(["lib/avcodec.lib"]);
});

const EARLIER_RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/1";
const THIS_RUN = "https://github.com/jmap-world/zganda-platform/actions/runs/2";
const IDENTITY_LENGTH = 64;
const QT = {
  identity: "2".repeat(IDENTITY_LENGTH),
  key: "windows-x64-release-x86-64-v3",
  layer: "qt-base",
};
const WINDOWS_MEDIA = {
  identity: "5".repeat(IDENTITY_LENGTH),
  key: "windows-x64-release-x86-64-v2",
  layer: "media",
};
const MACOS_ICU = {
  identity: "3".repeat(IDENTITY_LENGTH),
  key: "macos-arm64-release-apple-m1",
  layer: "icu",
};

/** A hold an earlier cold run left on a layer. */
const heldEarlier = (layer: Readonly<typeof QT>): Hold => ({
  identity: layer.identity,
  key: layer.key,
  layer: layer.layer,
  paths: ["lib/libQt6Core.a"],
  run: EARLIER_RUN,
});

/** A comparison of a layer this run, with the paths that differ. */
const comparedNow = (layer: Readonly<typeof QT>, paths: readonly string[]): Compared => ({
  compared: true,
  identity: layer.identity,
  key: layer.key,
  layer: layer.layer,
  paths,
});

test("a compared layer that matches clears its hold", () => {
  expect(nextHolds([heldEarlier(QT)], [comparedNow(QT, [])], THIS_RUN)).toEqual([]);
});

test("a compared layer that differs adds a hold with its paths and this run", () => {
  expect(nextHolds([], [comparedNow(QT, ["lib/libQt6Gui.a"])], THIS_RUN)).toEqual([
    {
      identity: QT.identity,
      key: QT.key,
      layer: QT.layer,
      paths: ["lib/libQt6Gui.a"],
      run: THIS_RUN,
    },
  ]);
});

test("a layer with nothing stored to compare keeps an earlier hold and adds none", () => {
  const nothing: Compared = {
    compared: false,
    identity: QT.identity,
    key: QT.key,
    layer: QT.layer,
    paths: [],
  };
  expect(nextHolds([heldEarlier(QT)], [nothing], THIS_RUN)).toEqual([heldEarlier(QT)]);
  expect(nextHolds([], [nothing], THIS_RUN)).toEqual([]);
});

test("holds of layers this run did not compare, of other platforms too, are kept", () => {
  const otherPlatform = heldEarlier(MACOS_ICU);
  expect(nextHolds([otherPlatform], [comparedNow(QT, [])], THIS_RUN)).toEqual([otherPlatform]);
});

test("a hold at an old identity goes once this run compares the layer at a new identity", () => {
  const moved = {
    identity: "4".repeat(IDENTITY_LENGTH),
    key: QT.key,
    layer: QT.layer,
  };
  expect(nextHolds([heldEarlier(QT)], [comparedNow(moved, [])], THIS_RUN)).toEqual([]);
});

/** A directory of comparisons, one for each layer, each with nothing stored to compare with. */
const nothingStored = async (layers: readonly Readonly<typeof QT>[]): Promise<string> => {
  const dir = await mkdtemp(join(root, "compared-"));
  await Promise.all(
    layers.map(async (layer: Readonly<typeof QT>, at) => {
      const nothing: Compared = {
        compared: false,
        identity: layer.identity,
        key: layer.key,
        layer: layer.layer,
        paths: [],
      };
      await writeCompared(nothing, join(dir, `${String(at)}.json`));
    }),
  );
  return dir;
};

test("a cold run with nothing stored for any layer pushes nothing, and its summary names each", async () => {
  const layers = [QT, MACOS_ICU];
  const registry = await layout();
  const before = {
    at: "2026-12-10T01:17:00Z",
    holds: [heldEarlier(WINDOWS_MEDIA)],
    run: EARLIER_RUN,
  };
  await pushReproStatus(before, registry);
  const result = await pushHolds(await nothingStored(layers), THIS_RUN, registry);
  expect(result.pushed).toBe(false);
  expect(result.status.holds).toEqual(before.holds);
  expect(await readReproStatus(registry)).toEqual([before]);
  for (const layer of layers) {
    expect(result.summary).toContain(`${layer.layer}@${layer.key} at ${layer.identity}`);
  }
});

test("the holds' summary is written before a cold run that compared nothing is refused", async () => {
  const layers = [QT, MACOS_ICU];
  const summary = join(root, "holds-summary.md");
  const compared = await nothingStored(layers);
  const registry = await layout();
  await pushReproStatus({ at: "2026-12-10T01:17:00Z", holds: [], run: EARLIER_RUN }, registry);
  await expectRefusal(reportHolds({ compared, run: THIS_RUN, summary }, registry), [compared]);
  const written = await readFile(summary, "utf8");
  for (const layer of layers) {
    expect(written).toContain(`${layer.layer}@${layer.key} at ${layer.identity}`);
  }
});
