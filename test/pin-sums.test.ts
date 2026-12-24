// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, file, serve, spawn } from "bun";
import { afterAll, expect, test } from "bun:test";
import { dirWith, fixture, removeDirs, sumOf } from "./pins-support";
import { Buffer } from "node:buffer";
import { join } from "node:path/posix";
import process from "node:process";
import { readPins } from "../src/pins";

const REPOSITORY = join(import.meta.dir, "..");
const TARBALL = Buffer.from("the bytes of a release tarball\n");
const TARBALL_SUM = new CryptoHasher("sha256").update(TARBALL).digest("hex");
const FILLED = `sha256 = "${TARBALL_SUM}"`;
const EMPTY = 'sha256 = ""';
const SUCCESS = 0;
const { Response: HttpResponse } = globalThis;

/**
 * Serves the tarball at exactly the addresses the fixtures name once their placeholders are
 * filled, and nothing else: a placeholder left unfilled, or a download of an asset whose checksum
 * is set, gets a 404 and fails the run.
 */
const server = serve({
  fetch: () => new HttpResponse("not found", { status: 404 }),
  hostname: "127.0.0.1",
  port: 0,
  routes: Object.fromEntries(
    [
      "/files/one-1.0.0.tar.gz",
      "/files/6.140/two-6.140.0.src.tar.xz",
      "/files/two-6.140.0-windows-x64.tar.zst",
      "/files/tool-3.0.11.tar.xz",
      "/files/schema.json",
      "/files/vs_BuildTools.exe",
    ].map((path) => [path, new HttpResponse(TARBALL)]),
  ),
});
const BASE = `http://127.0.0.1:${String(server.port)}`;

afterAll(async () => {
  await server.stop(true);
  await removeDirs();
});

/** A fixture with the server's address in place of `@BASE@`. */
const served = async (name: string): Promise<string> => {
  const text = await fixture(name);
  return text.replaceAll("@BASE@", BASE);
};

/** Runs the command line on a directory; returns its exit code and error output. */
const pinSums = async (dir: string): Promise<{ code: number; stderr: string }> => {
  const child = spawn({
    cmd: [process.execPath, "src/pin-sums.ts", dir],
    cwd: REPOSITORY,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stderr, code] = await Promise.all([child.stderr.text(), child.exited]);
  return { code, stderr };
};

const [BASE_TABLE, ENVIRONMENT] = await Promise.all([
  served("sums.toml"),
  served("sums-environment.toml"),
]);

const textOf = async (dir: string, name: string): Promise<string> => {
  const text = await file(join(dir, name)).text();
  return text;
};

test("pin-sums fills every empty sha256 and leaves every other byte as it was", async () => {
  const dir = await dirWith({ "base.toml": BASE_TABLE, "environment.toml": ENVIRONMENT });
  const run = await pinSums(dir);
  expect(run).toMatchObject({ code: SUCCESS });
  expect(await textOf(dir, "base.toml")).toBe(BASE_TABLE.replaceAll(EMPTY, FILLED));
  expect(await textOf(dir, "environment.toml")).toBe(ENVIRONMENT.replaceAll(EMPTY, FILLED));
});

test("pin-sums writes checksums that the loader reads, keeping the one already set", async () => {
  const dir = await dirWith({ "base.toml": BASE_TABLE, "environment.toml": ENVIRONMENT });
  await pinSums(dir);
  const [one, two] = await readPins(dir, { forBuild: true });
  expect(one).toMatchObject({ sha256: TARBALL_SUM });
  expect(two).toMatchObject({
    assets: { "macos-arm64": { sha256: sumOf("8") }, source: { sha256: TARBALL_SUM } },
  });
});

test("pin-sums downloads nothing and leaves a table whose checksums are all set byte for byte", async () => {
  const set = `sha256 = "${sumOf("9")}"`;
  const base = BASE_TABLE.replaceAll(EMPTY, set).replaceAll("/files/", "/absent/");
  const environment = ENVIRONMENT.replaceAll(EMPTY, set).replaceAll("/files/", "/absent/");
  const dir = await dirWith({ "base.toml": base, "environment.toml": environment });
  expect(await pinSums(dir)).toMatchObject({ code: SUCCESS });
  expect(await textOf(dir, "base.toml")).toBe(base);
  expect(await textOf(dir, "environment.toml")).toBe(environment);
});

test("pin-sums exits non-zero on a download that fails, and changes no file", async () => {
  const environment = ENVIRONMENT.replace("/files/schema.json", "/gone/schema.json");
  const dir = await dirWith({ "base.toml": BASE_TABLE, "environment.toml": environment });
  const { code, stderr } = await pinSums(dir);
  expect(code).not.toBe(SUCCESS);
  expect(stderr).toContain("/gone/schema.json");
  expect(stderr).toContain("404");
  expect(await textOf(dir, "base.toml")).toBe(BASE_TABLE);
  expect(await textOf(dir, "environment.toml")).toBe(environment);
});

test("pin-sums refuses an empty sha256 with no url in its table", async () => {
  const base = BASE_TABLE.replace(`url = "${BASE}/files/one-{version}.tar.gz"\n`, "");
  const dir = await dirWith({ "base.toml": base, "environment.toml": ENVIRONMENT });
  const { code, stderr } = await pinSums(dir);
  expect(code).not.toBe(SUCCESS);
  expect(stderr).toContain("base.toml:");
  expect(stderr).toContain("`one`");
  expect(await textOf(dir, "base.toml")).toBe(base);
});

test("pin-sums refuses an empty url before it downloads, naming the entry, and changes no file", async () => {
  // An update of `[msvc]` empties its `url` too, which another script fills first.
  const environment = ENVIRONMENT.replace(`url = "${BASE}/files/vs_BuildTools.exe"`, 'url = ""');
  const dir = await dirWith({ "base.toml": BASE_TABLE, "environment.toml": environment });
  const { code, stderr } = await pinSums(dir);
  expect(code).not.toBe(SUCCESS);
  expect(stderr).toContain("environment.toml:");
  expect(stderr).toContain("`[msvc]`");
  expect(stderr).not.toContain("downloading");
  expect(await textOf(dir, "base.toml")).toBe(BASE_TABLE);
  expect(await textOf(dir, "environment.toml")).toBe(environment);
});

test("pin-sums refuses an empty sha256 in an inline table before it downloads, naming the entry", async () => {
  const base = BASE_TABLE.replace(
    "options = []\n",
    'options = []\npatches = [{ file = "patches/one/fix.patch", sha256 = "" }]\n',
  );
  const dir = await dirWith({ "base.toml": base, "environment.toml": ENVIRONMENT });
  const { code, stderr } = await pinSums(dir);
  expect(code).not.toBe(SUCCESS);
  expect(stderr).toContain("base.toml");
  expect(stderr).toContain("`one`");
  expect(stderr).toContain("patches");
  expect(stderr).not.toContain("downloading");
  expect(await textOf(dir, "base.toml")).toBe(base);
});

test("pin-sums does not read an array element on a line of its own as a table header", async () => {
  const url = `url = "${BASE}/files/one-{version}.tar.gz"\n`;
  const base = BASE_TABLE.replace(`${EMPTY}\n${url}`, `${EMPTY}\nomitted = [\n  ["x"]\n]\n${url}`);
  const dir = await dirWith({ "base.toml": base, "environment.toml": ENVIRONMENT });
  expect(await pinSums(dir)).toMatchObject({ code: SUCCESS });
  expect(await textOf(dir, "base.toml")).toBe(base.replaceAll(EMPTY, FILLED));
});
