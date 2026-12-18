// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { binariesFile } from "../src/meson-native";

test("a program's command becomes one entry of a Meson native file's binaries", () => {
  expect(binariesFile("gas-preprocessor.pl", ["D:/tools/perl.exe", "D:/tools/gas.pl"])).toBe(
    "[binaries]\ngas-preprocessor.pl = ['D:/tools/perl.exe', 'D:/tools/gas.pl']\n",
  );
});

test("backslashes and quotes in a path are escaped as Meson strings need", () => {
  expect(binariesFile("tool", [String.raw`D:\it's\tool.exe`])).toBe(
    "[binaries]\ntool = ['D:\\\\it\\'s\\\\tool.exe']\n",
  );
});
