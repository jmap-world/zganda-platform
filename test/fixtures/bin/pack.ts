// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, eachInOrder, sha256File } from "../../../src/lib";
import { archiveWriter } from "../../../src/tar-writer";
import { join } from "node:path/posix";
import path from "node:path";
import process from "node:process";
import { readEnvironment } from "../../../src/pins";
import { stat } from "node:fs/promises";
import { walkTree } from "../../../src/tree";

/**
 * Packs the fixture sets that the fixtures workflow uploads (see make.sh), one directory per
 * format, each with its build.txt, into one reproducible archive under a top-level `bin/`: sorted
 * paths, the pinned epoch as every time, no owners, mode 0755 for a program and 0644 for a
 * record.
 * Usage: bun pack.ts <directory holding the sets> <archive to write>
 */

const FIRST_ARGUMENT = 2;
const PROGRAM = 0o755;
const RECORD = 0o644;
const SOURCE_DIR = import.meta.dir.replaceAll("\\", "/");

const [given, written] = process.argv.slice(FIRST_ARGUMENT);
if (typeof given !== "string" || typeof written !== "string") {
  throw new RefusalError("usage: bun pack.ts <directory holding the sets> <archive to write>");
}
const sets = path.resolve(given).replaceAll("\\", "/");
const out = path.resolve(written);
const env = await readEnvironment(join(SOURCE_DIR, "../../../pins"));
const entries = await walkTree(sets);
const writer = archiveWriter(out, env.sourceDateEpoch, "the fixtures");

/** The mode of an entry: a record is read, every other file is a program. */
const modeOf = (name: string): number => {
  if (name.endsWith(".txt")) {
    return RECORD;
  }
  return PROGRAM;
};

await eachInOrder(entries, async (entry) => {
  if (entry.kind !== "file") {
    throw new RefusalError(`${join(sets, entry.path)} is not a file`);
  }
  const { size } = await stat(join(sets, entry.path));
  const fields = { mode: modeOf(entry.path), name: `bin/${entry.path}`, size };
  await writer.addFile(fields, join(sets, entry.path));
});
await writer.finish();
process.stdout.write(
  `packed ${String(entries.length)} files into ${out}, sha256 ${await sha256File(out)}\n`,
);
