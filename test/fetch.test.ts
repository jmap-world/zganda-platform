// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, file, serve } from "bun";
import { RefusalError, run } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { applyPatches, fetchSource, unpackSource } from "../src/fetch";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import type { Component } from "../src/pins";
import type { Sourced } from "../src/sources";
import { URL } from "node:url";
import { join } from "node:path/posix";
import process from "node:process";
import { tmpdir } from "node:os";

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

const SUM_LENGTH = 64;
const CACHE_FILES = 1;
const made = await mkdtemp(join(tmpdir(), "fetch-test-"));
const root = await realpath(made);

/** A fresh directory under the root that `afterAll` removes. */
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  return dir;
};

const sumOfText = (content: string): string =>
  new CryptoHasher("sha256").update(content).digest("hex");

const requests: string[] = [];
const { Response: HttpResponse } = globalThis;
const server = serve({
  fetch: ({ url }: { readonly url: string }) => {
    requests.push(new URL(url).pathname);
    return new HttpResponse("archive bytes");
  },
  hostname: "127.0.0.1",
  port: 0,
});

afterAll(async () => {
  await server.stop(true);
  await rm(root, { recursive: true });
});

const sourceAt = (path: string, sha256: string): Sourced => ({
  name: "demo",
  sha256,
  url: `http://127.0.0.1:${String(server.port)}${path}`,
  version: "1.2.3",
});

const componentWith = (patches: Component["patches"]): Component => ({
  build: "cmake",
  layers: ["base"],
  license: "MIT",
  name: "demo",
  options: [],
  optionsBy: {},
  patches,
  producer: "demo",
  purl: "pkg:generic/demo@1.2.3",
  version: "1.2.3",
});

test("fetchSource returns a cached, verified archive without a second request", async () => {
  const cache = await tempDir();
  const source = sourceAt("/demo-1.2.3.tar.xz", sumOfText("archive bytes"));
  requests.length = 0;
  const first = await fetchSource(source, "linux-x64", cache);
  const second = await fetchSource(source, "linux-x64", cache);
  expect(second).toBe(first);
  expect(await readFile(first, "utf8")).toBe("archive bytes");
  expect(requests).toEqual(["/demo-1.2.3.tar.xz"]);
  expect(await readdir(cache)).toHaveLength(CACHE_FILES);
});

test("fetchSource refuses a differing hash, names both and removes the download", async () => {
  const cache = await tempDir();
  const wanted = "a".repeat(SUM_LENGTH);
  const error = await rejection(fetchSource(sourceAt("/bad.tar.gz", wanted), "source", cache));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining(wanted));
  expect(error).toHaveProperty("message", expect.stringContaining(sumOfText("archive bytes")));
  expect(await readdir(cache)).toEqual([]);
});

test("fetchSource refuses an empty pinned sum before any download", async () => {
  const cache = await tempDir();
  requests.length = 0;
  const error = await rejection(fetchSource(sourceAt("/empty.tar.gz", ""), "source", cache));
  expect(error).toBeInstanceOf(RefusalError);
  expect(requests).toEqual([]);
});

test("fetchSource downloads again when the cached file no longer matches", async () => {
  const cache = await tempDir();
  const source = sourceAt("/again.tar.gz", sumOfText("archive bytes"));
  const path = await fetchSource(source, "source", cache);
  await writeFile(path, "damaged");
  requests.length = 0;
  await fetchSource(source, "source", cache);
  expect(await readFile(path, "utf8")).toBe("archive bytes");
  expect(requests).toEqual(["/again.tar.gz"]);
});

const PATCH = `--- a/hello.txt
+++ b/hello.txt
@@ -1 +1 @@
-hello
+goodbye
`;

/** A source tree holding `hello.txt`, and a repository root holding the patch. */
const treeWithPatch = async (
  patch: string,
): Promise<{ repo: string; tree: string; sum: string }> => {
  const repo = await tempDir();
  const tree = join(repo, "work", "demo-1.2.3");
  await mkdir(tree, { recursive: true });
  await writeFile(join(tree, "hello.txt"), "hello\n");
  await writeFile(join(repo, "fix.patch"), patch);
  return { repo, sum: sumOfText(patch), tree };
};

test("applyPatches changes a file inside a directory nested in another git repository", async () => {
  const { repo, sum, tree } = await treeWithPatch(PATCH);
  await run(["git", "init", "--quiet", repo]);
  await applyPatches(componentWith([{ file: "fix.patch", sha256: sum }]), tree, repo);
  expect(await readFile(join(tree, "hello.txt"), "utf8")).toBe("goodbye\n");
});

const GIT_CONFIG_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"] as const;

/** Runs `action` with the global and system Git configuration both read from `config`. */
const withGitConfig = async (config: string, action: () => Promise<void>): Promise<void> => {
  const saved = GIT_CONFIG_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of GIT_CONFIG_KEYS) {
    process.env[key] = config;
  }
  try {
    await action();
  } finally {
    for (const [key, value] of saved) {
      if (typeof value === "string") {
        process.env[key] = value;
      } else {
        Reflect.deleteProperty(process.env, key);
      }
    }
  }
};

test("applyPatches gives the patch's bytes whatever the user's or the system's Git settings", async () => {
  const patch = PATCH.replace("+goodbye", "+goodbye  ");
  const { repo, sum, tree } = await treeWithPatch(patch);
  const config = join(repo, "gitconfig");
  await writeFile(config, "[core]\n\tautocrlf = true\n[apply]\n\twhitespace = fix\n");
  await withGitConfig(config, async () => {
    await applyPatches(componentWith([{ file: "fix.patch", sha256: sum }]), tree, repo);
  });
  expect(await readFile(join(tree, "hello.txt"), "utf8")).toBe("goodbye  \n");
});

test("applyPatches refuses a patch whose hash differs, before applying it", async () => {
  const { repo, tree } = await treeWithPatch(PATCH);
  const wrong = { file: "fix.patch", sha256: "b".repeat(SUM_LENGTH) };
  const error = await rejection(applyPatches(componentWith([wrong]), tree, repo));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("fix.patch"));
  expect(await readFile(join(tree, "hello.txt"), "utf8")).toBe("hello\n");
});

test("applyPatches refuses a patch with an empty pin, naming it", async () => {
  const { repo, tree } = await treeWithPatch(PATCH);
  const error = await rejection(
    applyPatches(componentWith([{ file: "fix.patch", sha256: "" }]), tree, repo),
  );
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("fix.patch"));
});

test("applyPatches refuses a patch file that is missing, naming it", async () => {
  const { repo, sum, tree } = await treeWithPatch(PATCH);
  const error = await rejection(
    applyPatches(componentWith([{ file: "gone.patch", sha256: sum }]), tree, repo),
  );
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("gone.patch"));
});

test("applyPatches refuses a patch that does not apply, naming it", async () => {
  const bad = PATCH.replace("-hello", "-absent");
  const { repo, sum, tree } = await treeWithPatch(bad);
  const error = await rejection(
    applyPatches(componentWith([{ file: "fix.patch", sha256: sum }]), tree, repo),
  );
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("fix.patch"));
});

/** An archive, made with `tar`, of the named entries under a directory. */
const archiveOf = async (entries: readonly string[], name: string): Promise<string> => {
  const dir = await tempDir();
  const content = join(dir, "content");
  await mkdir(content);
  await Promise.all(
    entries.map(async (entry) => {
      await mkdir(join(content, entry), { recursive: true });
      await writeFile(join(content, entry, "file.txt"), entry);
    }),
  );
  const archive = join(dir, name);
  await run(["tar", "-C", content, "-czf", archive, ...entries]);
  return archive;
};

test("unpackSource returns the single top directory", async () => {
  const archive = await archiveOf(["demo-1.2.3"], "demo.tar.gz");
  const dest = await tempDir();
  const top = await unpackSource(archive, join(dest, "out"));
  expect(top).toBe(join(dest, "out", "demo-1.2.3"));
  expect(await file(join(top, "file.txt")).exists()).toBe(true);
});

test("unpackSource refuses an archive with two top-level entries", async () => {
  const archive = await archiveOf(["one", "two"], "two.tar.gz");
  const dest = await tempDir();
  const error = await rejection(unpackSource(archive, join(dest, "out")));
  expect(error).toBeInstanceOf(RefusalError);
});

test("unpackSource reads a gzip archive named .tgz, as ICU names its releases", async () => {
  const archive = await archiveOf(["icu"], "icu4c-sources.tgz");
  const dest = await tempDir();
  const top = await unpackSource(archive, join(dest, "out"));
  expect(top).toBe(join(dest, "out", "icu"));
});

test("unpackSource reads a .tar.zst archive", async () => {
  const gz = await archiveOf(["zst-1.0"], "z.tar.gz");
  const zst = gz.replace(/\.tar\.gz$/u, ".tar.zst");
  await run(["sh", "-c", `gunzip -c "${gz}" | zstd -q -o "${zst}"`]);
  const dest = await tempDir();
  const top = await unpackSource(zst, join(dest, "out"));
  expect(top).toBe(join(dest, "out", "zst-1.0"));
});

test("unpackSource puts the files of a zip archive in a directory named after it", async () => {
  const dir = await tempDir();
  const content = join(dir, "content");
  await mkdir(content);
  await writeFile(join(content, "one.txt"), "one");
  await writeFile(join(content, "two.txt"), "two");
  const archive = join(dir, "fonts.zip");
  await run(["python", "-m", "zipfile", "-c", archive, "one.txt", "two.txt"], { cwd: content });
  const top = await unpackSource(archive, join(dir, "out"));
  expect(top).toBe(join(dir, "out", "fonts"));
  expect(await readFile(join(top, "two.txt"), "utf8")).toBe("two");
});

test("unpackSource puts the files of a zip archive in a directory named after it", async () => {
  const dir = await tempDir();
  const content = join(dir, "content");
  await mkdir(content);
  await writeFile(join(content, "one.txt"), "one");
  await writeFile(join(content, "two.txt"), "two");
  const archive = join(dir, "fonts.zip");
  await run(["python", "-m", "zipfile", "-c", archive, "one.txt", "two.txt"], { cwd: content });
  const top = await unpackSource(archive, join(dir, "out"));
  expect(top).toBe(join(dir, "out", "fonts"));
  expect(await readFile(join(top, "two.txt"), "utf8")).toBe("two");
});

test("unpackSource refuses an archive of a kind it does not know", async () => {
  const dir = await tempDir();
  const archive = join(dir, "demo.rar");
  await writeFile(archive, "");
  const error = await rejection(unpackSource(archive, join(dir, "out")));
  expect(error).toBeInstanceOf(RefusalError);
});
