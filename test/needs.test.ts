// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { FIXTURE_SETS, READOBJ, fixtureOf } from "./readobj-support";
import { compareNeeds, neededLibraries } from "../src/checks/needs";
import { expect, test } from "bun:test";

/**
 * What each ELF fixture needs: glibc, and on arm64 also its dynamic loader, which defines the
 * `__stack_chk_guard` that the stack protector reads there.
 */
const GLIBC: Readonly<Record<string, readonly string[]>> = {
  "elf-arm64": ["ld-linux-aarch64.so.1", "libc.so.6"],
  "elf-x64": ["libc.so.6"],
};

test.each(Object.entries(GLIBC))("the %s fixture needs only glibc", async (format, expected) => {
  const set = FIXTURE_SETS.find((candidate) => candidate.format === format);
  if (!set) {
    throw new Error(`no fixtures of ${format}`);
  }
  expect(await neededLibraries(fixtureOf(set, "hardened"), READOBJ)).toEqual([...expected]);
});

test("a PE image needs the DLLs it imports from", async () => {
  const set = FIXTURE_SETS.find((candidate) => candidate.format === "pe-x64");
  if (!set) {
    throw new Error("no fixtures of pe-x64");
  }
  expect(await neededLibraries(fixtureOf(set, "hardened"), READOBJ)).toContain("KERNEL32.dll");
});

test("compareNeeds names what is found but not expected, and what is expected but not found", () => {
  expect(compareNeeds(["a", "b"], ["b", "c"])).toEqual({ extra: ["a"], missing: ["c"] });
});

test("compareNeeds sorts what it names", () => {
  expect(compareNeeds(["z", "y", "b"], ["b", "d", "c"])).toEqual({
    extra: ["y", "z"],
    missing: ["c", "d"],
  });
});
