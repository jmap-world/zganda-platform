// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { msvcRenames, renameForMsvc } from "../src/meson-names";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

test("a static library Meson installs as libfoo.a is named foo.lib, in the same directory", () => {
  expect(
    msvcRenames({
      "D:/zp/work/dav1d/build/src/libdav1d.a": String.raw`D:/zp/prefix\lib\libdav1d.a`,
      "D:/zp/work/lcms2/build/src/liblcms2.a": "D:/zp/prefix/lib/liblcms2.a",
    }),
  ).toEqual([
    ["D:/zp/prefix/lib/libdav1d.a", "D:/zp/prefix/lib/dav1d.lib"],
    ["D:/zp/prefix/lib/liblcms2.a", "D:/zp/prefix/lib/lcms2.lib"],
  ]);
});

test("headers, package files and libraries not named lib*.a are left as they are", () => {
  expect(
    msvcRenames({
      "a/dav1d.pc": "D:/zp/prefix/lib/pkgconfig/dav1d.pc",
      "b/dav1d.h": "D:/zp/prefix/include/dav1d/dav1d.h",
      "c/foo.lib": "D:/zp/prefix/lib/foo.lib",
      "d/libfoo.a.txt": "D:/zp/prefix/share/libfoo.a.txt",
    }),
  ).toEqual([]);
});

test("renameForMsvc renames the installed archives and leaves every other file", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "meson-names-"));
  try {
    await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
    await writeFile(join(prefix, "lib", "libdav1d.a"), "archive");
    await writeFile(join(prefix, "lib", "pkgconfig", "dav1d.pc"), "Libs: -ldav1d\n");
    await renameForMsvc({
      "build/dav1d.pc": join(prefix, "lib", "pkgconfig", "dav1d.pc"),
      "build/src/libdav1d.a": join(prefix, "lib", "libdav1d.a"),
    });
    const left = await readdir(join(prefix, "lib"));
    expect(left.toSorted()).toEqual(["dav1d.lib", "pkgconfig"]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});
