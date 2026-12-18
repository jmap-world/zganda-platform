// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  COMPILED_PATH_EXCEPTIONS,
  type ExceptionScope,
  splitByExceptions,
} from "../src/checks/compiled-path-exceptions";
import type { Kind, Os } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { BUILD_PATHS } from "../src/build-paths";
import type { LayerName } from "../src/layer-names";
import { join } from "node:path/posix";
import { readPins } from "../src/pins";

const PREFIX = "/opt/zp/prefix";
const BASE = {
  components: ["gettext"],
  kind: "release",
  layer: "base",
  os: "macos",
  prefix: PREFIX,
} as const;
const scopeOf = (layer: LayerName, os: Os, components: readonly string[]): ExceptionScope => ({
  components,
  kind: "release",
  layer,
  os,
  prefix: PREFIX,
});
const LOCALE = `${PREFIX}/share/locale`;

test("a listed string in a listed file is tolerated", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  expect(splitByExceptions(found, BASE).tolerated).toEqual(found);
  expect(splitByExceptions(found, BASE).refused).toEqual([]);
});

test("the same string in a file the list does not name is refused", () => {
  const found = [{ file: "bin/demo", needle: LOCALE }];
  expect(splitByExceptions(found, BASE).refused).toEqual(found);
  expect(splitByExceptions(found, BASE).tolerated).toEqual([]);
});

test("the same string in the same file of another layer is refused", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  expect(splitByExceptions(found, scopeOf("kde", "macos", ["gettext"])).refused).toEqual(found);
});

test("the same string in the same file of a build for another operating system is refused", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  for (const os of ["linux", "windows"] as const) {
    expect(splitByExceptions(found, scopeOf("base", os, ["gettext"])).refused).toEqual(found);
  }
});

test("another string that holds the prefix is refused, even in a listed file", () => {
  const found = [
    { file: "bin/msgfmt", needle: `${PREFIX}/share/locale/extra` },
    { file: "bin/msgfmt", needle: `${PREFIX}/etc` },
  ];
  expect(splitByExceptions(found, BASE).refused).toEqual(found);
  expect(splitByExceptions(found, BASE).tolerated).toEqual([]);
});

test("a listed file that lacks the string is reported, though another listed file holds it", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  const { unused } = splitByExceptions(found, BASE);
  expect(unused).toContainEqual({ file: "bin/msgmerge", text: "{prefix}/share/locale" });
  expect(unused).not.toContainEqual({ file: "bin/msgfmt", text: "{prefix}/share/locale" });
});

test("a build that finds nothing reports every listed file of every entry for its build", () => {
  const listed = COMPILED_PATH_EXCEPTIONS.filter(
    (exception) => exception.layer === BASE.layer && exception.os === BASE.os,
  ).flatMap((exception) => exception.files.map((file) => ({ file, text: exception.text })));
  expect(splitByExceptions([], BASE).unused).toEqual(listed);
});

test("every exception names a component of the pins", async () => {
  const pins = await readPins(join(import.meta.dir, "..", "pins"), { forBuild: true });
  const names = pins.map((component) => component.name);
  for (const exception of COMPILED_PATH_EXCEPTIONS) {
    expect(names).toContain(exception.component);
  }
});

test("a build for another layer or operating system reports no unused exception", () => {
  expect(splitByExceptions([], scopeOf("kde", "macos", ["gettext"])).unused).toEqual([]);
  expect(splitByExceptions([], scopeOf("base", "linux", ["gettext"])).unused).toEqual([]);
});

test("a build of a layer that does not hold the exception's component reports none unused", () => {
  expect(splitByExceptions([], scopeOf("base", "macos", ["zlib"])).unused).toEqual([]);
});

test("a build that matches every exception of its layer and system reports none unused", () => {
  const found = COMPILED_PATH_EXCEPTIONS.flatMap((exception) =>
    exception.files.map((file) => ({ file, needle: exception.text.replace("{prefix}", PREFIX) })),
  );
  expect(splitByExceptions(found, BASE).unused).toEqual([]);
});

test("every exception gives a reason and names the files it covers", () => {
  for (const exception of COMPILED_PATH_EXCEPTIONS) {
    expect(exception.reason).not.toBe("");
    expect(exception.files).not.toEqual([]);
    expect(exception.text.startsWith("{prefix}")).toBe(true);
    expect(["linux", "macos", "windows"]).toContain(exception.os);
    expect(exception.kinds).not.toEqual([]);
    expect(exception.component).not.toBe("");
  }
});

test("a Windows exception covers the prefix by its short and its long name, and no other", () => {
  const scope: ExceptionScope = {
    components: ["kconfig"],
    kind: "debug",
    layer: "kde",
    os: "windows",
    prefix: BUILD_PATHS.windows.prefix,
  };
  const file = "bin/kconf_update.exe";
  const named = ["C:/PROGRA~1/zganda-platform/lib", "C:/Program Files/zganda-platform/lib"];
  const others = [
    "C:/Program Files (x86)/zganda-platform/lib",
    "C:/PROGRA~2/zganda-platform/lib",
    "D:/zp/prefix/lib",
  ];
  const found = [...named, ...others].map((needle) => ({ file, needle }));
  const { refused, tolerated } = splitByExceptions(found, scope);
  expect(tolerated.map((entry) => entry.needle)).toEqual(named);
  expect(refused.map((entry) => entry.needle)).toEqual(others);
});

/** Where KDE installs kconf_update, by operating system. */
const KCONF_UPDATE_FILES = {
  linux: "lib/libexec/kf6/kconf_update",
  macos: "lib/libexec/kf6/kconf_update",
  windows: "bin/kconf_update.exe",
} as const;

const ownPath = (os: Os): { file: string; needle: string } => ({
  file: KCONF_UPDATE_FILES[os],
  needle: `${PREFIX}/${KCONF_UPDATE_FILES[os]}`,
});
const library = (os: Os): { file: string; needle: string } => ({
  file: KCONF_UPDATE_FILES[os],
  needle: `${PREFIX}/lib`,
});
const kde = (os: Os, kind: Kind): ExceptionScope =>
  Object.assign(scopeOf("kde", os, ["kconfig"]), { kind });

/** The builds whose link removes unused functions: all but a Windows debug one. */
const DROPPING: readonly (readonly [Os, Kind])[] = [
  ["linux", "release"],
  ["linux", "debug"],
  ["linux", "asan"],
  ["macos", "release"],
  ["macos", "debug"],
  ["windows", "release"],
];

describe("kconf_update's own path, which only an unused function of KConfigCore holds", () => {
  test("is tolerated in a Windows debug build, whose link keeps every function", () => {
    const found = [library("windows"), ownPath("windows")];
    const { refused, unused } = splitByExceptions(found, kde("windows", "debug"));
    expect(refused).toEqual([]);
    expect(unused).toEqual([]);
  });

  test("is refused in every other build, whose link removes the function", () => {
    for (const [os, kind] of DROPPING) {
      const { refused, tolerated } = splitByExceptions([library(os), ownPath(os)], kde(os, kind));
      expect(refused).toEqual([ownPath(os)]);
      expect(tolerated).toEqual([library(os)]);
    }
  });

  test("is not reported unused by another build that holds only the library directory", () => {
    for (const [os, kind] of DROPPING) {
      expect(splitByExceptions([library(os)], kde(os, kind)).unused).toEqual([]);
    }
  });

  test("is reported unused by a Windows debug build that lacks it", () => {
    expect(splitByExceptions([library("windows")], kde("windows", "debug")).unused).toEqual([
      { file: KCONF_UPDATE_FILES.windows, text: `{prefix}/${KCONF_UPDATE_FILES.windows}` },
    ]);
  });
});
