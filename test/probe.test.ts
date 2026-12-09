// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { readAptProbe, readProbe } from "../src/identity";
import { RefusalError } from "../src/lib";

// What `cl` prints with no arguments, after vcvarsall, on windows-2025.
const BANNER = `Microsoft (R) C/C++ Optimizing Compiler Version 19.52.37029 for x64
Copyright (C) Microsoft Corporation.  All rights reserved.

usage: cl [ option... ] filename... [ /link linkoption... ]
`;
const SDK = "10.0.26100.0\\";

// What `dpkg-query -W -f '${Package}\t${Version}\n'` prints in the container.
const DPKG = `libc6\t2.39-0ubuntu8.4
libc6-dev\t2.39-0ubuntu8.4
libdbus-1-dev\t1.14.10-4ubuntu4.1
zlib1g\t1:1.3.dfsg-3.1ubuntu2.1
libssl3t64\t
`;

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

test("readAptProbe returns each wanted package's installed version", () => {
  const wanted = [
    { jobs: ["toolchain" as const], name: "libc6-dev" },
    { jobs: ["qt" as const], name: "libdbus-1-dev" },
  ];
  expect(readAptProbe(DPKG, wanted)).toEqual({
    packages: { "libc6-dev": "2.39-0ubuntu8.4", "libdbus-1-dev": "1.14.10-4ubuntu4.1" },
  });
});

test("readAptProbe refuses a wanted package the output lacks, naming it", () => {
  const wanted = [{ jobs: ["qt" as const], name: "libxkbcommon-dev" }];
  expect(() => readAptProbe(DPKG, wanted)).toThrow(RefusalError);
  expect(() => readAptProbe(DPKG, wanted)).toThrow("libxkbcommon-dev");
});

test("readAptProbe refuses a package dpkg knows but has not installed", () => {
  expect(() => readAptProbe(DPKG, [{ jobs: ["qt"], name: "libssl3t64" }])).toThrow("libssl3t64");
});
