// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { dirWith, removeDirs } from "./pins-support";
import { RefusalError } from "../src/lib";
import { checkProbed } from "../src/plan";
import { join } from "node:path/posix";
import { spawn } from "bun";

afterAll(removeDirs);

const NONE = 0;
const FAILURE = 1;
const ROOT = join(import.meta.dir, "..");
const MSVC = { windowsSdkVersion: "10.0.26100.0" };

/** Checks a probe of Windows x64 for Windows arm64. */
const checkingWindowsArm64 = (): void => {
  checkProbed({ msvc: { "windows-x64": MSVC } }, "probed.json", ["windows-arm64"]);
};

test("checkProbed asks for the probes of the named platforms alone", () => {
  expect(() => {
    checkProbed({ msvc: { "windows-x64": MSVC } }, "probed.json", ["windows-x64"]);
  }).not.toThrow();
  expect(() => {
    checkProbed({ msvc: {} }, "probed.json", ["macos-arm64"]);
  }).not.toThrow();
  expect(checkingWindowsArm64).toThrow(RefusalError);
  expect(checkingWindowsArm64).toThrow("windows-arm64");
});

/** What the plan command printed, and how it ended. */
interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the plan command with the arguments given. */
const planCommand = async (args: readonly string[]): Promise<Ran> => {
  const child = spawn({
    cmd: ["bun", "src/plan.ts", ...args],
    cwd: ROOT,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  return { code, stderr, stdout };
};

/** The path of a file holding a probe's JSON. */
const probeFile = async (probed: unknown): Promise<string> => {
  const dir = await dirWith({ "probed.json": JSON.stringify(probed) });
  return join(dir, "probed.json");
};

test("the plan command plans one platform cold", async () => {
  const probed = await probeFile({ msvc: { "windows-x64": MSVC } });
  const { code, stderr, stdout } = await planCommand([
    "--platform",
    "windows-x64",
    "--variant",
    "windows-x64-debug",
    "--cold",
    "--probed",
    probed,
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(NONE);
  expect(JSON.parse(stdout)).toMatchObject({ platform: "windows-x64" });
  expect(stdout).not.toContain('"build": false');
});

test("the plan command refuses a probe without the platform's own", async () => {
  const probed = await probeFile({ msvc: { "windows-x64": MSVC } });
  const { code, stderr } = await planCommand([
    "--platform",
    "windows-arm64",
    "--cold",
    "--probed",
    probed,
  ]);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain("windows-arm64");
  expect(stderr).toContain("probe");
});

test("the plan command plans the data layers cold with no probe", async () => {
  const { code, stdout } = await planCommand(["--data", "--cold"]);
  expect(code).toBe(NONE);
  expect(JSON.parse(stdout)).toMatchObject([{ build: true, key: "all", layer: "fonts" }]);
});

test("a plan of the data layers refuses a variant", async () => {
  const { code, stderr } = await planCommand(["--data", "--cold", "--variant", "all"]);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain("usage");
});

test("a cold plan that is also asked to look in GHCR is refused", async () => {
  const { code, stderr } = await planCommand(["--data", "--cold", "--published"]);
  expect(code).toBe(FAILURE);
  expect(stderr).toContain("cold");
});
