// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  EPOCH,
  EXECUTABLE,
  LINKS,
  PLAIN,
  SAMPLE,
  linksAt,
  manyFiles,
  modesIn,
  readBack,
  rejection,
  removeTemp,
  request,
  tempDir,
  touch,
  writeFiles,
  writeRawArchive,
  writeSample,
} from "./archive-support";
import { addedFiles, packLayer, snapshot, unpackLayer } from "../src/archive";
import { afterAll, expect, test } from "bun:test";
import { chmod, readFile, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { file, sleep } from "bun";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import process from "node:process";

const MILLISECONDS = 1000;
const LATER_MS = 1100;
const GZIP_MTIME = { end: 8, start: 4 } as const;
const GZIP_OS = 9;
const UNKNOWN_OS = 255;
const NONE = 0;
const HALF = 2;
const SETTLE_MS = 200;
const MEBIBYTE = 1_048_576;
const BIG_FILE_MIB = 8;
const MEMORY_GROWTH_LIMIT_MIB = 256;
const MANY_FILES = 20_000;
const MANY_FILES_TIMEOUT_MS = 30_000;
/** Packing must not hold the entries already written: 20,000 of them once took 5 GB. */
const MEMORY_GROWTH_LIMIT = MEMORY_GROWTH_LIMIT_MIB * MEBIBYTE;

afterAll(removeTemp);

/** Packs the sample tree twice, a second apart with its files touched, and returns the bytes. */
const packTwice = async (): Promise<Uint8Array[]> => {
  const prefix = await tempDir();
  const files = await writeSample(prefix);
  const out = await tempDir();
  await packLayer(request(prefix, files, join(out, "first.tar.gz")));
  await sleep(LATER_MS);
  await touch(prefix, Object.keys(SAMPLE));
  await packLayer(request(prefix, files, join(out, "second.tar.gz")));
  const archives = await Promise.all(
    ["first.tar.gz", "second.tar.gz"].map(async (name) => {
      const bytes = await file(join(out, name)).bytes();
      return bytes;
    }),
  );
  return archives;
};

/** Packs the sample tree, unpacks it into a fresh directory, and returns that directory. */
const roundTrip = async (): Promise<string> => {
  const prefix = await tempDir();
  const files = await writeSample(prefix);
  const archive = join(await tempDir(), "layer.tar.gz");
  const packed = await packLayer(request(prefix, files, archive));
  expect(packed.entries).toBe(files.length);
  const dest = await tempDir();
  expect(await unpackLayer(archive, dest)).toBe(files.length);
  return dest;
};

const packedTwice = await packTwice();

test("the same tree packed twice, a second apart, gives byte-identical archives", () => {
  const [one, two] = packedTwice;
  expect(two).toEqual(one);
});

test("the gzip header of an archive carries no time and no operating system", () => {
  const [header = new Uint8Array()] = packedTwice;
  const mtime = header.subarray(GZIP_MTIME.start, GZIP_MTIME.end);
  expect(mtime.every((byte) => byte === NONE)).toBe(true);
  expect(header[GZIP_OS]).toBe(UNKNOWN_OS);
});

test("packing then unpacking reproduces every file, its time and every link", async () => {
  const dest = await roundTrip();
  expect(await readBack(dest, Object.keys(SAMPLE))).toEqual(
    Object.values(SAMPLE).map((content) => [content, EPOCH * MILLISECONDS]),
  );
  expect(await linksAt(dest, Object.keys(LINKS))).toEqual(
    Object.values(LINKS).map((target) => [true, target]),
  );
});

test.skipIf(process.platform === "win32")(
  "packing then unpacking keeps the executable bit",
  async () => {
    const dest = await roundTrip();
    expect(await modesIn(dest, ["bin/tool", "lib/pkgconfig/demo.pc"])).toEqual([EXECUTABLE, PLAIN]);
  },
);

test("packLayer rejects when the archive it wrote reads back with fewer entries", async () => {
  const prefix = await tempDir();
  const files = await writeSample(prefix);
  const archive = join(await tempDir(), "layer.tar.gz");
  const error = await rejection(
    packLayer(request(prefix, files, archive), {
      afterWrite: async (out) => {
        const { size } = await stat(out);
        await truncate(out, Math.floor(size / HALF));
      },
    }),
  );
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(archive);
});

test("packLayer rejects when an entry of the archive it wrote has other content", async () => {
  const prefix = await tempDir();
  const files = await writeSample(prefix);
  const other = await tempDir();
  await writeSample(other);
  await writeFile(join(other, "bin/tool"), "#!/bin/sh\necho other\n");
  const archive = join(await tempDir(), "layer.tar.gz");
  const error = await rejection(
    packLayer(request(prefix, files, archive), {
      afterWrite: async (out) => {
        await packLayer(request(other, files, out));
      },
    }),
  );
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("bin/tool");
});

test("packLayer refuses a link whose target leaves the prefix", async () => {
  const prefix = await tempDir();
  await symlink("../../etc/passwd", join(prefix, "escape"));
  const archive = join(await tempDir(), "layer.tar.gz");
  const error = await rejection(packLayer(request(prefix, ["escape"], archive)));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("escape");
});

test("addedFiles returns only the files added since the snapshot, sorted", async () => {
  const prefix = await tempDir();
  await writeSample(prefix);
  const before = await snapshot(prefix);
  await writeFiles(prefix, { "lib/libnew.a": "new", "share/new/b.txt": "b" });
  await symlink("libnew.a", join(prefix, "lib/libnew-link.a"));
  expect(await addedFiles(before, prefix)).toEqual([
    "lib/libnew-link.a",
    "lib/libnew.a",
    "share/new/b.txt",
  ]);
});

test("addedFiles rejects when a file of the snapshot was modified, naming it", async () => {
  const prefix = await tempDir();
  await writeSample(prefix);
  const before = await snapshot(prefix);
  await writeFile(join(prefix, "lib/pkgconfig/demo.pc"), "prefix=/changed\n");
  const error = await rejection(addedFiles(before, prefix));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("lib/pkgconfig/demo.pc (changed)");
});

test("addedFiles rejects when a file of the snapshot vanished, naming it", async () => {
  const prefix = await tempDir();
  await writeSample(prefix);
  const before = await snapshot(prefix);
  await rm(join(prefix, "bin/tool"));
  const error = await rejection(addedFiles(before, prefix));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("bin/tool (removed)");
});

/** Packs a fresh tree of the files into `out`. */
const packFiles = async (files: Readonly<Record<string, string>>, out: string): Promise<void> => {
  const prefix = await tempDir();
  await writeFiles(prefix, files);
  await packLayer(request(prefix, Object.keys(files), out));
};

test("unpacking two archives that hold the same path into one directory is refused", async () => {
  const [out, dest] = await Promise.all([tempDir(), tempDir()]);
  await packFiles({ "lib/libshared.a": "first" }, join(out, "first.tar.gz"));
  await packFiles(
    { "lib/libonly.a": "only", "lib/libshared.a": "second" },
    join(out, "second.tar.gz"),
  );
  await unpackLayer(join(out, "first.tar.gz"), dest);
  const error = await rejection(unpackLayer(join(out, "second.tar.gz"), dest));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("lib/libshared.a");
  expect(await readFile(join(dest, "lib/libshared.a"), "utf8")).toBe("first");
  expect(await file(join(dest, "lib/libonly.a")).exists()).toBe(false);
});

test("packing to a destination that cannot be written rejects promptly, naming the layer", async () => {
  const prefix = await tempDir();
  await writeFiles(prefix, { big: "x".repeat(BIG_FILE_MIB * MEBIBYTE), small: "y" });
  const out = join(prefix, "no-such-directory", "layer.tar.gz");
  const error = await rejection(packLayer(request(prefix, ["big", "small"], out)));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("layer `base`");
  expect(String(error)).toContain(out);
});

test(
  "packing twenty thousand files keeps memory flat",
  async () => {
    const prefix = await tempDir();
    const files = await manyFiles(prefix, MANY_FILES);
    const out = join(await tempDir(), "many.tar.gz");
    const before = process.memoryUsage().rss;
    const packed = await packLayer(request(prefix, files, out));
    expect(packed.entries).toBe(MANY_FILES);
    expect(process.memoryUsage().rss - before).toBeLessThan(MEMORY_GROWTH_LIMIT);
  },
  MANY_FILES_TIMEOUT_MS,
);

test("an archive that holds a path both as a file and as a directory is refused", async () => {
  const archive = join(await tempDir(), "both.tar.gz");
  await writeRawArchive(archive, [
    { content: "file", name: "lib/a" },
    { content: "inside", name: "lib/a/b" },
  ]);
  const dest = await tempDir();
  const error = await rejection(unpackLayer(archive, dest));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("lib/a");
  expect(await file(join(dest, "lib/a")).exists()).toBe(false);
});

test("a link to a link to a directory of the archive leads to that directory", async () => {
  const archive = join(await tempDir(), "links.tar.gz");
  await writeRawArchive(archive, [
    { linkname: "b-link", name: "a-link" },
    { linkname: "dir", name: "b-link" },
    { content: "inside", name: "dir/file" },
  ]);
  const dest = await tempDir();
  await unpackLayer(archive, dest);
  expect(await readFile(join(dest, "a-link/file"), "utf8")).toBe("inside");
});

const CANNOT_READ = 0o000;
const AS_ROOT = typeof process.getuid === "function" && process.getuid() === NONE;

test.skipIf(process.platform === "win32" || AS_ROOT)(
  "packing a file that cannot be read rejects naming it, with nothing left unhandled",
  async () => {
    const prefix = await tempDir();
    await writeFiles(prefix, { big: "x".repeat(BIG_FILE_MIB * MEBIBYTE), secret: "s" });
    await chmod(join(prefix, "secret"), CANNOT_READ);
    const out = join(await tempDir(), "layer.tar.gz");
    const error = await rejection(packLayer(request(prefix, ["big", "secret"], out)));
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain("layer `base`: cannot read");
    expect(String(error)).toContain("secret");
    await sleep(SETTLE_MS);
  },
);

test.each([
  ["runs through a link of the archive partway along", "b-link/sub"],
  ["ends in a slash", "dir/sub/"],
])("a link whose target %s leads to the directory", async (_how, target) => {
  const archive = join(await tempDir(), "links.tar.gz");
  await writeRawArchive(archive, [
    { linkname: target, name: "a-link" },
    { linkname: "dir", name: "b-link" },
    { content: "inside", name: "dir/sub/file" },
  ]);
  const dest = await tempDir();
  await unpackLayer(archive, dest);
  expect(await readFile(join(dest, "a-link/file"), "utf8")).toBe("inside");
});
