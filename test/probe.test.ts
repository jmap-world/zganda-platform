// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { compilerOf, fullVersionOf, parseProbed } from "../src/probe";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { readProbe } from "../src/identity";

// What `cl` prints with no arguments, after vcvarsall, on windows-2025.
const BANNER = `Microsoft (R) C/C++ Optimizing Compiler Version 19.52.37032 for x64
Copyright (C) Microsoft Corporation.  All rights reserved.

usage: cl [ option... ] filename... [ /link linkoption... ]
`;
const PINNED = "19.52.37032";
const SDK = "10.0.26100.0\\";

test("readProbe reads the SDK without its backslash once cl is the pinned compiler", () => {
  expect(readProbe({ WindowsSDKVersion: SDK }, BANNER, PINNED)).toEqual({
    windowsSdkVersion: "10.0.26100.0",
  });
});

test("readProbe refuses a cl other than the pinned one, naming both", () => {
  const banner = BANNER.replace("37032", "37029");
  expect(() => readProbe({ WindowsSDKVersion: SDK }, banner, PINNED)).toThrow(RefusalError);
  expect(() => readProbe({ WindowsSDKVersion: SDK }, banner, PINNED)).toThrow(
    /19\.52\.37029.*19\.52\.37032/u,
  );
});

test("readProbe refuses a missing WindowsSDKVersion", () => {
  expect(() => readProbe({}, BANNER, PINNED)).toThrow("WindowsSDKVersion");
});

test("readProbe refuses a banner with no version", () => {
  const banner = "'cl' is not recognized as an internal or external command";
  expect(() => readProbe({ WindowsSDKVersion: SDK }, banner, PINNED)).toThrow(RefusalError);
});

test("compilerOf reads the version cl prints, without the revision some builds add", () => {
  expect(compilerOf(BANNER)).toBe(PINNED);
  expect(compilerOf("Compiler Version 19.0.4215.1 for ARM64")).toBe("19.0.4215");
});

test("fullVersionOf pads the minor version and the build as _MSC_FULL_VER does", () => {
  expect(fullVersionOf(PINNED)).toBe("195237032");
  expect(fullVersionOf("19.0.4215")).toBe("190004215");
});

test("parseProbed reads back the JSON of the probes it was written from", () => {
  const probed = {
    msvc: {
      "windows-x64": readProbe({ WindowsSDKVersion: SDK }, BANNER, PINNED),
    },
  };
  expect(parseProbed(JSON.stringify(probed), "probed.json")).toEqual(probed);
});

test.each([
  ["no msvc object", {}],
  ["an MSVC probe for a platform without MSVC", { msvc: { "macos-arm64": {} } }],
  ["an MSVC probe without its SDK", { msvc: { "windows-arm64": { msvcFullVersion: "1" } } }],
] as const)("parseProbed refuses %s", (_what, value) => {
  expect(() => parseProbed(JSON.stringify(value), "probed.json")).toThrow(RefusalError);
});
