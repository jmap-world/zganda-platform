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

test("a failed step shows the end of the log it names, and still fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "step-log-"));
  try {
    const log = join(dir, "config.log");
    await writeFile(log, "checking for cl.exe... no\n");
    const shown: string[] = [];
    const show = (text: string): void => {
      shown.push(text);
    };
    const written = await rejection(runStep({ cmd: ["false"], cwd: dir, env: {}, log }, show));
    expect(String(written)).toContain("`false` failed");
    expect(shown).toEqual([`the end of ${log}:\nchecking for cl.exe... no\n`]);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a failed step whose log was never written shows nothing more, and still fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "step-log-"));
  try {
    const shown: string[] = [];
    const show = (text: string): void => {
      shown.push(text);
    };
    const step = { cmd: ["false"], cwd: dir, env: {}, log: join(dir, "missing.log") };
    const error = await rejection(runStep(step, show));
    expect(String(error)).toContain("`false` failed");
    expect(shown).toEqual([]);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
