// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type ArchiveIndex, linkType, resolveInArchive } from "../src/unpack";
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "unpack-links-test-"));
const root = await realpath(made);

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** The index of an archive that holds the given directories and links. */
const indexOf = (
  directories: readonly string[],
  links: Readonly<Record<string, string>>,
): ArchiveIndex => ({
  directories: new Set(directories),
  links: new Map(Object.entries(links)),
});

test("a path through no link resolves to itself, without empty and dot names", () => {
  expect(resolveInArchive(indexOf([], {}), "a//b/./c/")).toBe("a/b/c");
});

test("a link met on the way is replaced by its target", () => {
  const index = indexOf(["real"], { alias: "real" });
  expect(resolveInArchive(index, "alias")).toBe("real");
  expect(resolveInArchive(index, "alias/sub/file")).toBe("real/sub/file");
});

test("a target is relative to the directory the link is in, and may go up", () => {
  const index = indexOf(["lib", "share", "share/data"], { "lib/data": "../share/data" });
  expect(resolveInArchive(index, "lib/data")).toBe("share/data");
});

test("a chain of links is followed to its end, whatever the order they were listed in", () => {
  const index = indexOf(["real"], { first: "second", second: "third", third: "real" });
  expect(resolveInArchive(index, "first")).toBe("real");
});

test("a link cycle ends instead of looping, and resolves to a name of the cycle", () => {
  const two = indexOf([], { first: "second", second: "first" });
  expect(["first", "second"]).toContain(resolveInArchive(two, "first"));
  expect(["first", "second"]).toContain(resolveInArchive(two, "second"));
  const itself = indexOf([], { loop: "loop" });
  expect(resolveInArchive(itself, "loop")).toBe("loop");
});

test("a link to a directory of the archive is a directory link", async () => {
  const index = indexOf(["real"], { alias: "real", through: "alias" });
  expect(await linkType(root, index, "alias")).toBe("dir");
  expect(await linkType(root, index, "through")).toBe("dir");
});

test("a link to a file of the archive is a file link", async () => {
  const index = indexOf([], { alias: "target.txt" });
  expect(await linkType(root, index, "alias")).toBe("file");
});

test("a link to something outside the archive is typed by what is on disk", async () => {
  const dest = await mkdtemp(join(root, "dest-"));
  await mkdir(join(dest, "below-dir"));
  await writeFile(join(dest, "below-file"), "");
  const index = indexOf([], {
    "to-dir": "below-dir",
    "to-file": "below-file",
    "to-nothing": "nowhere",
  });
  expect(await linkType(dest, index, "to-dir")).toBe("dir");
  expect(await linkType(dest, index, "to-file")).toBe("file");
  expect(await linkType(dest, index, "to-nothing")).toBe("file");
});

test("a link cycle is a file link, since nothing on disk is at its end", async () => {
  const dest = await mkdtemp(join(root, "cycle-"));
  const index = indexOf([], { first: "second", second: "first" });
  expect(await linkType(dest, index, "first")).toBe("file");
});
