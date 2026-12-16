// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILD_PATHS, buildPathsOf, namesOf, pathsOutput } from "../src/build-paths";
import { describe, expect, test } from "bun:test";
import type { BuildSystem } from "../src/pins";
import { PLATFORMS } from "../src/platform";
import { prefixFor } from "../src/recipes";
import { relocateCmake } from "../src/layers/base-relocate";

const WINDOWS = BUILD_PATHS.windows.prefix;
const LONG = "C:/Program Files/zganda-platform";

describe("the prefix a recipe is given on Windows", () => {
  for (const build of ["cmake", "kde", "qt"] as const satisfies readonly BuildSystem[]) {
    test(`${build}, which runs CMake, gets the long name`, () => {
      expect(prefixFor(build, WINDOWS)).toBe(LONG);
    });
  }
  for (const build of ["autotools", "configure", "meson", "openssl"] as const) {
    test(`${build} gets the short name, which holds no space`, () => {
      expect(prefixFor(build, WINDOWS)).toBe(WINDOWS);
      expect(prefixFor(build, WINDOWS)).not.toContain(" ");
    });
  }
});

test("a recipe that runs CMake gets a prefix of macOS or Linux as it is", () => {
  expect(prefixFor("cmake", BUILD_PATHS.linux.prefix)).toBe(BUILD_PATHS.linux.prefix);
  expect(prefixFor("qt", BUILD_PATHS.macos.prefix)).toBe(BUILD_PATHS.macos.prefix);
});

test("only a whole C:/PROGRA~1 directory is given the long name", () => {
  expect(prefixFor("cmake", "C:/PROGRA~10/zganda-platform")).toBe("C:/PROGRA~10/zganda-platform");
  expect(prefixFor("cmake", "D:/PROGRA~1/zganda-platform")).toBe("D:/PROGRA~1/zganda-platform");
});

test("a Windows package file is relocated whether it names the prefix short or long", () => {
  const head = "get_filename_component(_IMPORT_PREFIX ...)\n";
  const text = `${head}set(A "${WINDOWS}/lib/a.lib")\nset(B "${LONG}/lib/b.lib")\n`;
  const at = `\${_IMPORT_PREFIX}`;
  expect(relocateCmake(text, WINDOWS)).toBe(
    `${head}set(A "${at}/lib/a.lib")\nset(B "${at}/lib/b.lib")\n`,
  );
});

test("the prefix has the same two names whichever of them it is given by", () => {
  expect(namesOf(WINDOWS).toSorted()).toEqual([LONG, WINDOWS].toSorted());
  expect(namesOf(LONG).toSorted()).toEqual([LONG, WINDOWS].toSorted());
  expect(namesOf(BUILD_PATHS.linux.prefix)).toEqual([BUILD_PATHS.linux.prefix]);
});

const BEFORE = 0;
const AFTER_SIGN = 1;

/** The `name=value` lines of a step's outputs, as a record. */
const outputsOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(BEFORE, at), line.slice(at + AFTER_SIGN)];
    }),
  );

test.each(Object.values(PLATFORMS).map((platform) => platform.id))(
  "the workflow is given the fixed directories of %s",
  (platform) => {
    const { prefix, tools, work } = buildPathsOf(platform);
    expect(outputsOf(pathsOutput(platform))).toMatchObject({ prefix, tools, work });
  },
);

test("the names the Windows job compares are the prefix's directory by both its names", () => {
  const outputs = outputsOf(pathsOutput("windows-x64"));
  expect(WINDOWS.startsWith(`${outputs["short-name"]}/`)).toBe(true);
  expect(prefixFor("cmake", WINDOWS).startsWith(`${outputs["long-name"]}/`)).toBe(true);
});
