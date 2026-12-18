// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { join } from "node:path/posix";
import { spawn } from "bun";

const FAILURE = 1;
const ROOT = join(import.meta.dir, "..");

/** What a release command printed to stderr, and how it ended. */
interface Ran {
  readonly code: number;
  readonly stderr: string;
}

/** Runs a release command with the arguments given. */
const publishCommand = async (args: readonly string[]): Promise<Ran> => {
  const child = spawn({
    cmd: ["bun", "src/publish/cli.ts", ...args],
    cwd: ROOT,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stderr, code] = await Promise.all([child.stderr.text(), child.exited]);
  return { code, stderr };
};

test("platform-status refuses an unknown platform by name, before it reaches GHCR", async () => {
  const { code, stderr } = await publishCommand(["platform-status", "--platform", "amiga-m68k"]);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain("`amiga-m68k` is not a platform");
  expect(stderr).not.toContain("usage");
});

test("ensure-record refuses a digest that is not one, before it reaches GHCR", async () => {
  const { code, stderr } = await publishCommand([
    "ensure-record",
    "--dir",
    "/nowhere",
    "--layer",
    "fonts",
    "--key",
    "all",
    "--digest",
    "latest",
  ]);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain("latest");
  expect(stderr).not.toContain("usage");
});
