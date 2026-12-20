// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import {
  checkMsvcLibraries,
  libSearchPath,
  refuseUnfoundLibraries,
  unfoundLibraries,
} from "../src/checks/pkg-config-libs";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { expectRefusal } from "./pins-support";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

/** A pkg-config variable reference, `${name}`. */
const ref = (name: string): string => ["$", "{", name, "}"].join("");

const ZLIB_PC = [
  `prefix=${ref("pcfiledir")}/../..`,
  `libdir=${ref("prefix")}/lib`,
  "",
  "Name: zlib",
  `Libs: -L${ref("libdir")} -llibzs`,
  `Cflags: -I${ref("prefix")}/include`,
  "",
].join("\n");

test("a library the Libs line names is found as name.lib", () => {
  expect(unfoundLibraries(ZLIB_PC, ["libzs.lib"])).toEqual([]);
  expect(unfoundLibraries(ZLIB_PC, ["zlib.lib"])).toEqual(["libzs"]);
});

test("variables in a library's name are expanded, and CRLF line ends are read", () => {
  const pc = `suffix=d\r\nLibs: -L${ref("prefix")}/lib -lpcre2-8${ref("suffix")}\r\n`;
  expect(unfoundLibraries(pc, ["pcre2-8d.lib"])).toEqual([]);
  expect(unfoundLibraries(pc, ["pcre2-8.lib"])).toEqual(["pcre2-8d"]);
});

test("Libs.private is read as well, and other lines are not", () => {
  const pc = "Libs: -lz\nLibs.private: -lws2_32\nRequires: -lother\n";
  expect(unfoundLibraries(pc, ["z.lib", "ws2_32.lib"])).toEqual([]);
  expect(unfoundLibraries(pc, ["z.lib"])).toEqual(["ws2_32"]);
});

test("checkMsvcLibraries names a C++ library of GCC or LLVM that Libs.private asks for", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pc-libs-cxx-"));
  try {
    await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
    await writeFile(join(prefix, "lib", "heif.lib"), "");
    await writeFile(
      join(prefix, "lib", "pkgconfig", "libheif.pc"),
      `libdir=${ref("pcfiledir")}/..\nLibs: -L${ref("libdir")} -lheif\nLibs.private: -lstdc++\n`,
    );
    expect(await checkMsvcLibraries(prefix)).toEqual([
      "lib/pkgconfig/libheif.pc names -lstdc++, but neither the prefix's lib/ nor LIB holds stdc++.lib",
    ]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

test("checkMsvcLibraries names each package file whose library the prefix does not hold", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pkg-config-libs-"));
  try {
    await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
    await writeFile(join(prefix, "lib", "libzs.lib"), "");
    await writeFile(join(prefix, "lib", "jpeg-static.lib"), "");
    await writeFile(join(prefix, "lib", "pkgconfig", "zlib.pc"), ZLIB_PC);
    await writeFile(join(prefix, "lib", "pkgconfig", "libjpeg.pc"), "Libs: -L/x -ljpeg\n");
    expect(await checkMsvcLibraries(prefix)).toEqual([
      "lib/pkgconfig/libjpeg.pc names -ljpeg, but neither the prefix's lib/ nor LIB holds jpeg.lib",
    ]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

test("checkMsvcLibraries finds nothing in a prefix without libraries or package files", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pc-libs-empty-"));
  try {
    expect(await checkMsvcLibraries(prefix)).toEqual([]);
    await mkdir(join(prefix, "lib"));
    expect(await checkMsvcLibraries(prefix)).toEqual([]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

const variantOn = (os: string): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === os);
  if (!found) {
    throw new Error(`no ${os} variant`);
  }
  return found;
};

test("refuseUnfoundLibraries refuses a Windows layer's package file, and passes the others", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pc-libs-refuse-"));
  try {
    await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
    await writeFile(join(prefix, "lib", "libde265.lib"), "");
    await writeFile(join(prefix, "lib", "pkgconfig", "libde265.pc"), "Libs: -lde265\n");
    await expectRefusal(refuseUnfoundLibraries("media", prefix, variantOn("windows")), [
      "media",
      "lib/pkgconfig/libde265.pc names -lde265",
    ]);
    await refuseUnfoundLibraries("media", prefix, variantOn("macos"));
    await refuseUnfoundLibraries("media", prefix);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

test("checkMsvcLibraries reads share/pkgconfig as well", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pc-libs-share-"));
  try {
    await mkdir(join(prefix, "share", "pkgconfig"), { recursive: true });
    await writeFile(join(prefix, "share", "pkgconfig", "proto.pc"), "Libs: -lproto\n");
    expect(await checkMsvcLibraries(prefix)).toEqual([
      "share/pkgconfig/proto.pc names -lproto, but neither the prefix's lib/ nor LIB holds proto.lib",
    ]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

test("checkMsvcLibraries finds a system library in the linker's search path, in any case", async () => {
  const prefix = await mkdtemp(join(tmpdir(), "pc-libs-system-"));
  try {
    const sdk = join(prefix, "sdk");
    await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
    await mkdir(sdk);
    await writeFile(join(sdk, "WS2_32.Lib"), "");
    await writeFile(join(sdk, "bcrypt.lib"), "");
    await writeFile(join(prefix, "lib", "pkgconfig", "net.pc"), "Libs: -lws2_32 -lbcrypt -lgone\n");
    expect(await checkMsvcLibraries(prefix, [sdk])).toEqual([
      "lib/pkgconfig/net.pc names -lgone, but neither the prefix's lib/ nor LIB holds gone.lib",
    ]);
  } finally {
    await rm(prefix, { force: true, recursive: true });
  }
});

test("libSearchPath reads the directories of MSVC's LIB variable", () => {
  expect(libSearchPath("C:/VC/lib/x64;;C:/Kits/um/x64;")).toEqual([
    "C:/VC/lib/x64",
    "C:/Kits/um/x64",
  ]);
  expect(libSearchPath()).toEqual([]);
});
