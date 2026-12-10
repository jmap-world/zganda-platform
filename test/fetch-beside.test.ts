// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { file, serve } from "bun";
import { freshDir, removeAll } from "./release-stubs";
import { Buffer } from "node:buffer";
import { RefusalError } from "../src/lib";
import { fetchBeside } from "../src/llvm-signatures";
import { join } from "node:path/posix";

const dirs: string[] = [];
afterAll(async () => {
  await removeAll(dirs);
});

const NOT_FOUND = 404;
const ANY_PORT = 0;
const HALF = "half of a signature";

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

/** A refusal, as a server answers a file it does not have. */
const refuse = (): Response => new globalThis.Response("", { status: NOT_FOUND });

/** An answer whose body breaks off after its first part, as a lost connection does. */
const breakOff = (): Response =>
  new globalThis.Response(
    new globalThis.ReadableStream({
      pull: (controller: Readonly<ReadableStreamDefaultController>): void => {
        controller.enqueue(Buffer.from(HALF));
        controller.error(new Error("the connection broke off"));
      },
    }),
  );

/** Runs `body` against a local server that answers every request with `answer`, then stops it. */
const withServer = async (
  answer: () => Response,
  body: (url: string) => Promise<void>,
): Promise<void> => {
  const server = serve({ fetch: answer, port: ANY_PORT });
  try {
    await body(server.url.href);
  } finally {
    await server.stop(true);
  }
};

/** Where a fresh test downloads the file beside. */
const archiveIn = async (): Promise<string> => {
  const root = await freshDir("fetch-beside-");
  dirs.push(root);
  return join(root, "a.tar");
};

/** Whether the signature or its part file is left beside the archive. */
const leftBeside = async (archive: string): Promise<boolean[]> => {
  const left = await Promise.all(
    [`${archive}.sig`, `${archive}.sig.part`].map(async (path) => {
      const exists = await file(path).exists();
      return exists;
    }),
  );
  return left;
};

test("leaves no file when the server refuses", async () => {
  const archive = await archiveIn();
  await withServer(refuse, async (url) => {
    expect(await rejection(fetchBeside(url, archive, ".sig"))).toBeInstanceOf(RefusalError);
  });
  expect(await leftBeside(archive)).toEqual([false, false]);
});

test("leaves no part file when the download breaks off", async () => {
  const archive = await archiveIn();
  await withServer(breakOff, async (url) => {
    await rejection(fetchBeside(url, archive, ".sig"));
  });
  expect(await leftBeside(archive)).toEqual([false, false]);
});
