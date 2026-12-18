// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { logTail, runStep } from "../src/run-step";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostStepEnv } from "../src/host-fence";
import { join } from "node:path/posix";
import path from "node:path";
import process from "node:process";
import { rejection } from "./archive-support";
import { tmpdir } from "node:os";

const LINES = 3;

/** A step command that fails on every system: Bun, by its own path, exiting with 1. */
const FAILING = [process.execPath, "-e", "process.exit(1)"];
const FAILED = `\`${FAILING.join(" ")}\` failed`;

/** The name PATH has in this process's variables: on Windows it is usually `Path`. */
const PATH_NAME = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

/** A script for Bun that writes the PATH it runs with, under any spelling, to its last argument. */
const WRITE_PATH = [
  "const out = process.argv.at(-1);",
  'const found = Object.entries(process.env).find(([name]) => name.toUpperCase() === "PATH");',
  'require("node:fs").writeFileSync(out, found?.[1] ?? "");',
].join("\n");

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
    const written = await rejection(runStep({ cmd: FAILING, cwd: dir, env: {}, log }, show));
    expect(String(written)).toContain(FAILED);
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
    const step = { cmd: FAILING, cwd: dir, env: {}, log: join(dir, "missing.log") };
    const error = await rejection(runStep(step, show));
    expect(String(error)).toContain(FAILED);
    expect(shown).toEqual([]);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a step runs with the PATH of this machine's builds, fenced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "step-log-"));
  try {
    const out = join(dir, "path");
    const directories = ["/opt/homebrew/opt/llvm/bin", "/usr/bin", "/bin", "/usr/local/sbin"];
    const env = { [PATH_NAME]: directories.join(path.delimiter) };
    await runStep({ cmd: [process.execPath, "-e", WRITE_PATH, out], cwd: dir, env });
    const { [PATH_NAME]: expected = "" } = hostStepEnv(env);
    expect(await readFile(out, "utf8")).toBe(expected);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
