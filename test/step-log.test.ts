// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, hostPlatform } from "../src/platform";
import { expect, test } from "bun:test";
import { logTail, runStep } from "../src/run-step";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fencedEnv } from "../src/host-fence";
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

test("a step runs with the PATH of this machine's builds, fenced on macOS", async () => {
  const dir = await mkdtemp(join(tmpdir(), "step-log-"));
  try {
    const out = join(dir, "path");
    const env = { PATH: "/opt/homebrew/opt/llvm/bin:/usr/bin:/bin:/usr/local/sbin" };
    await runStep({ cmd: ["/bin/sh", "-c", `printf %s "$PATH" > ${out}`], cwd: dir, env });
    const { PATH: expected } = fencedEnv(PLATFORMS[hostPlatform()].os, env, { env: {} });
    expect(await readFile(out, "utf8")).toBe(expected ?? "");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
