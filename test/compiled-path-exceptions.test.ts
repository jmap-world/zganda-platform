// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  COMPILED_PATH_EXCEPTIONS,
  splitByExceptions,
} from "../src/checks/compiled-path-exceptions";
import { expect, test } from "bun:test";

const PREFIX = "/opt/zp/prefix";
const BASE = { layer: "base", prefix: PREFIX } as const;
const LOCALE = `${PREFIX}/share/locale`;

test("a listed string in a listed file is tolerated", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  expect(splitByExceptions(found, BASE)).toEqual({ refused: [], tolerated: found });
});

test("the same string in a file the list does not name is refused", () => {
  const found = [{ file: "bin/demo", needle: LOCALE }];
  expect(splitByExceptions(found, BASE)).toEqual({ refused: found, tolerated: [] });
});

test("the same string in the same file of another layer is refused", () => {
  const found = [{ file: "bin/msgfmt", needle: LOCALE }];
  expect(splitByExceptions(found, { layer: "kde", prefix: PREFIX }).refused).toEqual(found);
});

test("another string that holds the prefix is refused, even in a listed file", () => {
  const found = [
    { file: "bin/msgfmt", needle: `${PREFIX}/share/locale/extra` },
    { file: "bin/msgfmt", needle: `${PREFIX}/etc` },
  ];
  expect(splitByExceptions(found, BASE)).toEqual({ refused: found, tolerated: [] });
});

test("every exception gives a reason and names the files it covers", () => {
  for (const exception of COMPILED_PATH_EXCEPTIONS) {
    expect(exception.reason).not.toBe("");
    expect(exception.files).not.toEqual([]);
    expect(exception.text.startsWith("{prefix}")).toBe(true);
  }
});
