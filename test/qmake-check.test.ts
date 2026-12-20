// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { checkQmake, qmakeFindings, runBatch } from "../src/smoke/qmake-check";
import { file, spawn } from "bun";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path/posix";
import process from "node:process";
import { qmakeOf } from "../src/smoke/probe";
import { tmpdir } from "node:os";
import { variantById } from "../src/platform";
import { writeQmake } from "../src/layers/qt-qmake";

const WINDOWS = variantById("windows-arm64-release-armv8.2-a");
const MACOS = variantById("macos-arm64-debug");
const SUCCESS = 0;
const FAILURE = 1;

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zp-qmake-check-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

describe("the qmake the smoke program hands CXX-Qt", () => {
  test("on Windows is the batch file by a path with backslashes only", () => {
    expect(qmakeOf(WINDOWS, "D:/zp/smoke")).toBe(String.raw`D:\zp\smoke\bin\qmake.bat`);
  });

  test("on macOS is the shell script by its POSIX path", () => {
    expect(qmakeOf(MACOS, "/zp/smoke")).toBe("/zp/smoke/bin/qmake");
  });
});

describe("qmakeFindings", () => {
  test("accepts a version of three numbers and a zero exit code", () => {
    expect(qmakeFindings("qmake", { code: SUCCESS, stderr: "", stdout: "6.12.1\r\n" })).toEqual([]);
  });

  test("names the program, its exit code and both outputs when it fails", () => {
    const [finding] = qmakeFindings(String.raw`D:\p\bin\qmake.bat`, {
      code: FAILURE,
      stderr: "The system cannot find the path specified.\r\n",
      stdout: "",
    });
    expect(finding).toContain(String.raw`D:\p\bin\qmake.bat exited with 1`);
    expect(finding).toContain("The system cannot find the path specified.");
  });

  test("refuses a zero exit code that printed no version", () => {
    const [finding] = qmakeFindings("qmake", {
      code: SUCCESS,
      stderr: "",
      stdout: "**Unknown**\n",
    });
    expect(finding).toContain("exited with 0");
  });
});

test("checkQmake asks nothing of a macOS variant, whose qmake CXX-Qt runs without cmd.exe", async () => {
  await expect(checkQmake(MACOS, join(root, "missing"))).resolves.toBeUndefined();
});

/**
 * A program that prints its arguments as JSON, compiled by Bun into a standalone executable,
 * which stands in for the host's qmake.
 */
const compileArgumentPrinter = async (outfile: string): Promise<void> => {
  const source = join(root, "printer", "print-arguments.ts");
  await file(source).write("console.log(JSON.stringify(process.argv.slice(2)));\n");
  const child = spawn({
    cmd: [process.execPath, "build", "--compile", source, "--outfile", outfile],
    stderr: "inherit",
    stdout: "ignore",
  });
  expect(await child.exited).toBe(SUCCESS);
};

/** Writes the wrapper into a prefix, beside an argument printer as the host's qmake. */
const prefixWithPrinter = async (): Promise<string> => {
  const prefix = join(root, "prefix");
  await writeQmake(prefix, "windows");
  await mkdir(join(prefix, "host", "bin"), { recursive: true });
  await compileArgumentPrinter(join(prefix, "host", "bin", "qmake.exe"));
  return prefix;
};

// The batch file runs only under cmd.exe; on other systems its text is tested in qt-qmake.test.ts.
test.skipIf(process.platform !== "win32")(
  "the wrapper, run as Rust runs a batch file with an empty environment, reaches the host's qmake with its target_qt.conf",
  async () => {
    const prefix = await prefixWithPrinter();
    const answer = await runBatch(qmakeOf(WINDOWS, prefix), ["-query", "QT_VERSION"]);
    expect({ code: answer.code, stderr: answer.stderr }).toEqual({ code: SUCCESS, stderr: "" });
    const printed: unknown = JSON.parse(answer.stdout);
    const args: string[] = [];
    if (Array.isArray(printed)) {
      args.push(...printed.map(String));
    }
    const [flag, conf = "", ...rest] = args;
    expect([flag, ...rest]).toEqual(["-qtconf", "-query", "QT_VERSION"]);
    expect(await realpath(conf)).toBe(await realpath(join(prefix, "bin", "target_qt.conf")));
  },
);
