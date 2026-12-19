// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { FIXTURE_SETS, READOBJ, fixtureOf } from "./readobj-support";
import { expect, test } from "bun:test";
import { neededLibraries } from "../src/checks/needs";

test("a PE image needs the DLLs it imports from", async () => {
  const set = FIXTURE_SETS.find((candidate) => candidate.format === "pe-x64");
  if (!set) {
    throw new Error("no fixtures of pe-x64");
  }
  expect(await neededLibraries(fixtureOf(set, "hardened"), READOBJ)).toContain("KERNEL32.dll");
});

test("a Mach-O image needs the libraries it loads, by install name", async () => {
  const set = FIXTURE_SETS.find((candidate) => candidate.format === "macho-arm64");
  if (!set) {
    throw new Error("no fixtures of macho-arm64");
  }
  expect(await neededLibraries(fixtureOf(set, "hardened"), READOBJ)).toEqual([
    "/usr/lib/libSystem.B.dylib",
  ]);
});
