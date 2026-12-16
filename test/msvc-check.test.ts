// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { checkMsvc } from "../src/checks/msvc";

/** What `cl` prints with no arguments, after vcvarsall, on windows-2025. */
const BANNER = `Microsoft (R) C/C++ Optimizing Compiler Version 19.52.37032 for x64
Copyright (C) Microsoft Corporation.  All rights reserved.

usage: cl [ option... ] filename... [ /link linkoption... ]
`;

test("checkMsvc passes when cl's _MSC_FULL_VER is the platform's", () => {
  expect(() => {
    checkMsvc(BANNER, "195237032");
  }).not.toThrow();
});

test("checkMsvc refuses another compiler build, naming both versions", () => {
  expect(() => {
    checkMsvc(BANNER, "195237029");
  }).toThrow(RefusalError);
  expect(() => {
    checkMsvc(BANNER, "195237029");
  }).toThrow(/195237032.*195237029/u);
});

test("checkMsvc refuses a newer platform compiler too: /GL objects link only with their own", () => {
  expect(() => {
    checkMsvc(BANNER.replace("37032", "37029"), "195237032");
  }).toThrow(RefusalError);
});
