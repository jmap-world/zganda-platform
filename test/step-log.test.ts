// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { logTail, runStep } from "../src/build-steps";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path/posix";
import { rejection } from "./archive-support";
import { tmpdir } from "node:os";

const LINES = 3;

test("the tail of a log is its last lines", () => {
  expect(logTail("a\nb\nc\nd\ne\n", LINES)).toBe("c\nd\ne\n");
  expect(logTail("a\nb\n", LINES)).toBe("a\nb\n");
});

test("a failed step that names a log still fails, whether or not the log was written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "step-log-"));
  try {
    const log = join(dir, "config.log");
    await writeFile(log, "checking for cl.exe... no\n");
    const written = await rejection(runStep({ cmd: ["false"], cwd: dir, env: {}, log }));
    expect(String(written)).toContain("`false` failed");
    const missing = join(dir, "missing.log");
    const unwritten = await rejection(runStep({ cmd: ["false"], cwd: dir, env: {}, log: missing }));
    expect(String(unwritten)).toContain("`false` failed");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
