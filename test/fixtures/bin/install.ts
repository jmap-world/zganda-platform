// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { fetchSource, unpackSource } from "../../../src/fetch";
import { RefusalError } from "../../../src/lib";
import type { Sourced } from "../../../src/sources";
import { TOML } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { readFile } from "node:fs/promises";

/**
 * Downloads the binary checks' fixtures that fixtures.toml names, checks them against its
 * sha256, and unpacks them into build/fixtures/bin, where the tests read them.
 * Usage: bun install.ts (from the repository's root)
 */

const SOURCE_DIR = import.meta.dir.replaceAll("\\", "/");

const table: unknown = TOML.parse(await readFile(join(SOURCE_DIR, "fixtures.toml"), "utf8"));

/** One field of fixtures.toml, which must be a string that is not empty. */
const field = (key: string): string => {
  if (typeof table !== "object" || table === null) {
    throw new RefusalError("fixtures.toml must be a table");
  }
  const value: unknown = Reflect.get(table, key);
  if (typeof value !== "string" || value === "") {
    throw new RefusalError(`fixtures.toml must give \`${key}\` as a string`);
  }
  return value;
};

const source: Sourced = {
  name: field("name"),
  sha256: field("sha256"),
  url: field("url"),
  version: field("version"),
};
const archive = await fetchSource(source, "source", "build/sources");
const unpacked = await unpackSource(archive, "build/fixtures");
process.stdout.write(`fixtures unpacked into ${unpacked}\n`);
