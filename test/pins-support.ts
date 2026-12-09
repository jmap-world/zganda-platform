// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { RefusalError } from "../src/lib";
import { expect } from "bun:test";
import { file } from "bun";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const HEX_DIGITS = 64;
const FIXTURES = join(import.meta.dir, "fixtures", "pins");

/** A checksum made of one repeated digit. */
export const sumOf = (digit: string): string => digit.repeat(HEX_DIGITS);

/** A fixture of `test/fixtures/pins/`. */
export const fixture = async (name: string): Promise<string> => {
  const text = await file(join(FIXTURES, name)).text();
  return text;
};

/** The text with one passage replaced; fails when the passage is not there. */
export const changed = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) {
    throw new Error(`the fixture has no \`${from}\``);
  }
  return text.replace(from, to);
};

const made: string[] = [];
const FIRST = 0;

/** A fresh directory holding the given files, removed by `removeDirs`. */
export const dirWith = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "pins-test-"));
  made.push(dir);
  await Promise.all(
    Object.keys(files).map(async (name) => {
      await writeFile(join(dir, name), files[name] ?? "");
    }),
  );
  return dir;
};

export const removeDirs = async (): Promise<void> => {
  const dirs = made.splice(FIRST);
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { force: true, recursive: true });
    }),
  );
};

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

/** Expects a refusal whose message holds every one of the fragments. */
export const expectRefusal = async (
  promise: Readonly<Promise<unknown>>,
  fragments: readonly string[],
): Promise<void> => {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(RefusalError);
  for (const fragment of fragments) {
    expect(error).toHaveProperty("message", expect.stringContaining(fragment));
  }
};
