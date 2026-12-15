// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  APT_KEY_PREFIX,
  DPKG_QUERY_FORMAT,
  aptVersionsOf,
  readAptProbe,
  readProbe,
} from "../src/identity";
import { DPKG, LIBC6_DEV_CLOSURE } from "./apt-fixture";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { parseProbed } from "../src/probe";

// What `cl` prints with no arguments, after vcvarsall, on windows-2025.
const BANNER = `Microsoft (R) C/C++ Optimizing Compiler Version 19.52.37029 for x64
Copyright (C) Microsoft Corporation.  All rights reserved.

usage: cl [ option... ] filename... [ /link linkoption... ]
`;
const SDK = "10.0.26100.0\\";

test("readProbe reads the toolset, the SDK without its backslash, and _MSC_FULL_VER", () => {
  expect(readProbe({ VCToolsVersion: "14.52.37029", WindowsSDKVersion: SDK }, BANNER)).toEqual({
    msvcFullVersion: "195237029",
    vcToolsVersion: "14.52.37029",
    windowsSdkVersion: "10.0.26100.0",
  });
});

test("readProbe pads the minor version and the build as _MSC_FULL_VER does", () => {
  const banner = "Microsoft (R) C/C++ Optimizing Compiler Version 19.0.4215.1 for ARM64";
  const probe = readProbe({ VCToolsVersion: "14.0.4215", WindowsSDKVersion: SDK }, banner);
  expect(probe.msvcFullVersion).toBe("190004215");
});

test("readProbe refuses an empty VCToolsVersion", () => {
  expect(() => readProbe({ VCToolsVersion: "", WindowsSDKVersion: SDK }, BANNER)).toThrow(
    RefusalError,
  );
});

test("readProbe refuses a missing WindowsSDKVersion", () => {
  expect(() => readProbe({ VCToolsVersion: "14.52.37029" }, BANNER)).toThrow("WindowsSDKVersion");
});

test("readProbe refuses a banner with no version", () => {
  const env = { VCToolsVersion: "14.52.37029", WindowsSDKVersion: SDK };
  expect(() => readProbe(env, "'cl' is not recognized as an internal or external command")).toThrow(
    RefusalError,
  );
});

const LIBC6_DEV = { jobs: ["toolchain" as const], name: "libc6-dev" };
const LIBDBUS_DEV = { jobs: ["qt-base" as const], name: "libdbus-1-dev" };

test("readAptProbe follows Depends and Pre-Depends to every installed package", () => {
  const probe = readAptProbe(DPKG, [LIBC6_DEV]);
  expect(probe.closures).toEqual({ "libc6-dev": LIBC6_DEV_CLOSURE });
  expect(Object.keys(probe.packages).toSorted()).toEqual(LIBC6_DEV_CLOSURE);
  expect(probe.packages["libcrypt1"]).toBe("1:4.4.36-4build1");
});

test("readAptProbe takes the installed alternative, and a virtual package's providers", () => {
  const { closures } = readAptProbe(DPKG, [LIBDBUS_DEV]);
  expect(closures["libdbus-1-dev"]).toEqual([
    "gcc-14-base",
    "libc6",
    "libdbus-1-3",
    "libdbus-1-dev",
    "libgcc-s1",
    "libpkgconf3",
    "libsystemd0",
    "mawk",
    "pkgconf",
    "pkgconf-bin",
    "sgml-base",
    "xml-core",
  ]);
});

test("readAptProbe refuses a dependency that nothing installed satisfies", () => {
  const withoutAwk = DPKG.split("\n")
    .filter((line) => !line.startsWith("mawk\t"))
    .join("\n");
  expect(() => readAptProbe(withoutAwk, [LIBDBUS_DEV])).toThrow("awk");
});

test("readAptProbe refuses a wanted package the output lacks, naming it", () => {
  const wanted = [{ jobs: ["qt-base" as const], name: "libxkbcommon-dev" }];
  expect(() => readAptProbe(DPKG, wanted)).toThrow(RefusalError);
  expect(() => readAptProbe(DPKG, wanted)).toThrow("libxkbcommon-dev");
});

test("readAptProbe refuses a package dpkg knows but has not installed", () => {
  expect(() => readAptProbe(DPKG, [{ jobs: ["qt-base"], name: "libssl3t64" }])).toThrow(
    "libssl3t64",
  );
});

test("readAptProbe refuses output in another format", () => {
  expect(() => readAptProbe("libc6\t2.39-0ubuntu8.4\n", [LIBC6_DEV])).toThrow(DPKG_QUERY_FORMAT);
});

test("aptVersionsOf gives the union of the closures, keyed for the environment", () => {
  const probe = readAptProbe(DPKG, [LIBC6_DEV, LIBDBUS_DEV]);
  const versions = aptVersionsOf(probe, ["libc6-dev", "libdbus-1-dev"]);
  expect(versions[`${APT_KEY_PREFIX}libcrypt1`]).toBe("1:4.4.36-4build1");
  expect(versions[`${APT_KEY_PREFIX}libsystemd0`]).toBe("255.4-1ubuntu8.6");
  expect(Object.keys(aptVersionsOf(probe, ["libc6-dev"]))).toHaveLength(LIBC6_DEV_CLOSURE.length);
  expect(() => aptVersionsOf(probe, ["zlib1g"])).toThrow("zlib1g");
});

test("parseProbed reads back the JSON of the probes it was written from", () => {
  const probed = {
    apt: { "linux-arm64": readAptProbe(DPKG, [LIBC6_DEV, LIBDBUS_DEV]) },
    msvc: {
      "windows-x64": readProbe({ VCToolsVersion: "14.52.37029", WindowsSDKVersion: SDK }, BANNER),
    },
  };
  expect(parseProbed(JSON.stringify(probed), "probed.json")).toEqual(probed);
});

test.each([
  ["no msvc object", { apt: {} }],
  ["an apt probe for a platform without apt", { apt: { "macos-arm64": {} }, msvc: {} }],
  [
    "a closure that is not a list of names",
    { apt: { "linux-x64": { closures: { libfoo: [true] }, packages: {} } }, msvc: {} },
  ],
  [
    "a version that is not a string",
    { apt: { "linux-x64": { closures: {}, packages: { libfoo: true } } }, msvc: {} },
  ],
  [
    "an MSVC probe without its SDK",
    { apt: {}, msvc: { "windows-arm64": { msvcFullVersion: "1", vcToolsVersion: "1" } } },
  ],
] as const)("parseProbed refuses %s", (_what, value) => {
  expect(() => parseProbed(JSON.stringify(value), "probed.json")).toThrow(RefusalError);
});
