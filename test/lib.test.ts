// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, sleep, spawn } from "bun";
import { RefusalError, mapInBatches, run, sha256File } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path/posix";
import nativePath from "node:path";
import { pathToFileURL } from "node:url";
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

const LARGE_FILE_BYTES = 20_000_000;
const LARGE_FILE_FILL = 7;
const made = await mkdtemp(join(tmpdir(), "lib-test-"));
const root = await realpath(made);

/** A fresh directory under the root that `afterAll` removes. */
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  return dir;
};

afterAll(async () => {
  await rm(root, { recursive: true });
});

test("run returns the standard output of a command", async () => {
  expect(await run(["echo", "hello"])).toBe("hello\n");
});

test("run refuses a failing command, naming it and its exit code", async () => {
  const error = await rejection(run(["false"]));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("false"));
  expect(error).toHaveProperty("message", expect.stringContaining("exit 1"));
});

test("run refuses a command that does not exist", async () => {
  const error = await rejection(run(["zganda-platform-no-such-tool"]));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("zganda-platform-no-such-tool"));
  expect(error).toHaveProperty("cause", expect.any(Error));
});

test("run passes the working directory and the extra environment on", async () => {
  const dir = await tempDir();
  const script = "console.log(process.env.ZGANDA_TEST_VALUE); console.log(process.cwd());";
  const out = await run([process.execPath, "-e", script], {
    cwd: dir,
    env: { ZGANDA_TEST_VALUE: "set" },
  });
  expect(out).toBe(`set\n${nativePath.resolve(dir)}\n`);
});

test("sha256File returns the lowercase hex digest of a file", async () => {
  const path = join(await tempDir(), "abc.txt");
  await writeFile(path, "abc");
  expect(await sha256File(path)).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("sha256File hashes a file larger than one stream chunk", async () => {
  const path = join(await tempDir(), "large.bin");
  const bytes = new Uint8Array(LARGE_FILE_BYTES).fill(LARGE_FILE_FILL);
  await writeFile(path, bytes);
  expect(await sha256File(path)).toBe(new CryptoHasher("sha256").update(bytes).digest("hex"));
});

const ITEMS = 7;
const BATCH = 3;
const STEP = 1;

test("mapInBatches keeps the items' order and runs at most the batch size at once", async () => {
  const items = [...Array.from({ length: ITEMS }).keys()];
  let running = 0;
  let most = 0;
  const results = await mapInBatches(items, BATCH, async (item) => {
    running += STEP;
    most = Math.max(most, running);
    await sleep(ITEMS - item);
    running -= STEP;
    return item * item;
  });
  expect(results).toEqual(items.map((item) => item * item));
  expect(most).toBe(BATCH);
});

const ITEM_LIST = [...Array.from({ length: BATCH + STEP }).keys()];
const ZERO = 0;
const FRACTION = 1.5;
const BAD_SIZES = [ZERO, -STEP, FRACTION, Number.NaN, Number.POSITIVE_INFINITY];

test("mapInBatches rejects the whole call when one step rejects", async () => {
  const failure = new Error("step failed");
  const error = await rejection(
    mapInBatches(ITEM_LIST, BATCH, async (item) => {
      await sleep(STEP);
      if (item === BATCH) {
        throw failure;
      }
      return item;
    }),
  );
  expect(error).toBe(failure);
});

test("mapInBatches refuses a batch size that is not a whole number of at least 1", async () => {
  const errors = await Promise.all(
    BAD_SIZES.map(async (size) => {
      const error = await rejection(
        mapInBatches(ITEM_LIST, size, async (item) => {
          await sleep(STEP);
          return item;
        }),
      );
      return error;
    }),
  );
  for (const error of errors) {
    expect(error).toBeInstanceOf(RangeError);
  }
});

test("a command shown on request writes its output to standard error, not to standard output", async () => {
  const dir = await tempDir();
  const talker = join(dir, "talker.ts");
  await writeFile(talker, 'process.stdout.write("from the child\\n");\n');
  const runner = join(dir, "runner.ts");
  const lib = pathToFileURL(nativePath.join(import.meta.dir, "..", "src", "lib.ts")).href;
  await writeFile(
    runner,
    `import { run } from ${JSON.stringify(lib)};
await run([process.execPath, ${JSON.stringify(talker)}], { showOutput: true });
process.stdout.write("the result\\n");
`,
  );
  const child = spawn({ cmd: [process.execPath, runner], stderr: "pipe", stdout: "pipe" });
  const [out, err] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  expect(out.trim()).toBe("the result");
  expect(err.trim()).toBe("from the child");
});
