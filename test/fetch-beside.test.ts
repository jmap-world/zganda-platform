// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { fetchBeside, fetchBesideWith } from "../src/llvm-signatures";
import { file, serve } from "bun";
import { freshDir, removeAll } from "./release-stubs";
import { Buffer } from "node:buffer";
import { RefusalError } from "../src/lib";
import type { RetryPolicy } from "../src/fetch";
import { join } from "node:path/posix";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * `fetchBeside` must leave nothing beside the archive when a download fails. The failing server
 * streams many chunks with short pauses, so that the client has written part of the file, and
 * then closes its connections, as a dropped connection does.
 */

const dirs: string[] = [];
afterAll(async () => {
  await removeAll(dirs);
});

const ANY_PORT = 0;
const KIB = 1024;
const CHUNK_KIB = 64;
const CHUNK = Buffer.alloc(CHUNK_KIB * KIB, "s");
/** Fifty chunks, about 3.2 MB, sent before the connections are closed. */
const CHUNKS = 50;
const PAUSE_MS = 2;
const NEXT = 1;
const NOT_FOUND = 404;
/** One attempt, so that the attempt that breaks off is the last. */
const ONE_TRY: RetryPolicy = { attempts: 1, delayMs: 0 };

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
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
  const server = serve({
    fetch: () => new globalThis.Response("", { status: NOT_FOUND }),
    port: ANY_PORT,
  });
  const error = await rejection(fetchBeside(server.url.href, archive, ".sig"));
  await server.stop(true);
  expect(error).toBeInstanceOf(RefusalError);
  expect(await leftBeside(archive)).toEqual([false, false]);
});

/**
 * A server whose answer streams `CHUNKS` chunks with a pause before each and then waits; and
 * what breaks the answer off: once every chunk is sent, the server closes its connections.
 */
const breakingServer = (): { url: string; breakOff: () => Promise<void> } => {
  const sent = Promise.withResolvers<boolean>();
  const stopped = Promise.withResolvers<boolean>();
  const count = { chunks: 0 };
  const body = new globalThis.ReadableStream({
    pull: async (controller: Readonly<ReadableStreamDefaultController>): Promise<void> => {
      if (count.chunks === CHUNKS) {
        sent.resolve(true);
        await stopped.promise;
        return;
      }
      await sleep(PAUSE_MS);
      controller.enqueue(CHUNK);
      count.chunks += NEXT;
    },
  });
  const server = serve({ fetch: () => new globalThis.Response(body), port: ANY_PORT });
  return {
    breakOff: async (): Promise<void> => {
      await sent.promise;
      await server.stop(true);
      stopped.resolve(true);
    },
    url: server.url.href,
  };
};

test("leaves no part file when the download breaks off after megabytes", async () => {
  const archive = await archiveIn();
  const { breakOff, url } = breakingServer();
  const download = rejection(fetchBesideWith(ONE_TRY)(url, archive, ".sig"));
  await breakOff();
  await download;
  expect(await leftBeside(archive)).toEqual([false, false]);
});
