// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path/posix";
import { manyFiles } from "./archive-support";
import process from "node:process";
import { spawn } from "bun";
import { tmpdir } from "node:os";

const root = await mkdtemp(join(tmpdir(), "snapshot-limit-"));

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** The default limit, on macOS, of open files for a process. */
const OPEN_FILES = 256;
/** Many more files than the limit, as the prefix of the Qt layers holds. */
const FILES = 4000;
const SNAPSHOT = join(import.meta.dir, "..", "src", "layer-diff.ts");
const SLOW_MS = 120_000;
const SUCCESS = 0;

test.skipIf(process.platform === "win32")(
  "a snapshot of a prefix with more files than a process may open at once is taken",
  async () => {
    const prefix = root;
    await manyFiles(prefix, FILES);
    const script = `const { snapshot } = await import(${JSON.stringify(SNAPSHOT)}); console.log((await snapshot(${JSON.stringify(prefix)})).size);`;
    const child = spawn({
      cmd: [
        "sh",
        "-c",
        `ulimit -n ${String(OPEN_FILES)} && exec "$0" -e "$1"`,
        process.execPath,
        script,
      ],
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      child.stdout.text(),
      child.stderr.text(),
      child.exited,
    ]);
    expect(stderr).toBe("");
    expect(stdout.trim()).toBe(String(FILES));
    expect(code).toBe(SUCCESS);
  },
  SLOW_MS,
);
