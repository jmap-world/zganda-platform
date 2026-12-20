// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { describe, expect, test } from "bun:test";
import { qmakeOf } from "../src/smoke/probe";
import { variantById } from "../src/platform";

const WINDOWS = variantById("windows-arm64-release-armv8.2-a");
const MACOS = variantById("macos-arm64-debug");

describe("the qmake the smoke program hands CXX-Qt", () => {
  test("on Windows is the copy of the host's qmake, by a path with backslashes only", () => {
    expect(qmakeOf(WINDOWS, "D:/zp/smoke")).toBe(String.raw`D:\zp\smoke\bin\qmake.exe`);
  });

  test("on macOS is the shell script by its POSIX path", () => {
    expect(qmakeOf(MACOS, "/zp/smoke")).toBe("/zp/smoke/bin/qmake");
  });
});
