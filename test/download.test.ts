// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { DownloadError, download, isLocalWriteFailure, retryAfterMsOf } from "../src/download";
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { serve, sleep } from "bun";
import { RefusalError } from "../src/lib";
import type { RetryOptions } from "../src/retry";
import { URL } from "node:url";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const ONCE = 1;
const TWICE = 2;
const NOT_FOUND = 404;
const FORBIDDEN = 403;
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR = 500;
const ASKED_SECONDS = 7;
const MS_PER_SECOND = 1000;
const TRIES = 3;
/** Waits for nothing: the tests are about what is tried again, not about how long it waits. */
const noWait = async (): Promise<void> => {
  await Promise.resolve();
};
const QUICK: RetryOptions = { sleep: noWait, tries: TRIES };
const LATE_MS = 100;
const CHUNK = 65_536;

const dir = await mkdtemp(join(tmpdir(), "download-test-"));
const requests: string[] = [];

/** The requests the server has had for one path. */
const requestsFor = (path: string): number => requests.filter((seen) => seen === path).length;

const { Headers, Response: HttpResponse } = globalThis;

/** A body that sends a few bytes and then breaks off, as a connection reset in transfer does. */
const cutBody = async function* cutBody(): AsyncGenerator<Uint8Array> {
  yield new Uint8Array(CHUNK);
  await sleep(LATE_MS);
  throw new Error("connection reset");
};

/** A failing answer to the paths that start with `prefix`: to every request, or the first alone. */
interface Failing {
  readonly prefix: string;
  readonly status: number;
  readonly always: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

const FAILING: readonly Failing[] = [
  { always: true, prefix: "/missing", status: NOT_FOUND },
  { always: true, prefix: "/forbidden", status: FORBIDDEN },
  { always: true, prefix: "/down", status: SERVER_ERROR },
  { always: false, prefix: "/flaky", status: SERVER_ERROR },
  {
    always: false,
    headers: { "retry-after": String(ASKED_SECONDS) },
    prefix: "/busy",
    status: TOO_MANY_REQUESTS,
  },
  { always: false, prefix: "/slow", status: REQUEST_TIMEOUT },
];

const failingFor = (pathname: string): Failing | undefined =>
  FAILING.find(
    (failing) =>
      pathname.startsWith(failing.prefix) && (failing.always || requestsFor(pathname) === ONCE),
  );

/**
 * Answers `/cut...` with a broken-off body the first time only, each path of `FAILING` with its
 * failure, and anything else with the archive.
 */
const server = serve({
  fetch: ({ url }: { readonly url: string }) => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    if (pathname.startsWith("/cut") && requestsFor(pathname) === ONCE) {
      return new HttpResponse(cutBody(), { headers: { "content-length": String(CHUNK * TWICE) } });
    }
    const failing = failingFor(pathname);
    if (failing) {
      return new HttpResponse("", {
        headers: failing.headers ?? {},
        status: failing.status,
      });
    }
    return new HttpResponse("archive bytes");
  },
  hostname: "127.0.0.1",
  port: 0,
});

afterAll(async () => {
  await server.stop(true);
  await rm(dir, { recursive: true });
});

const urlOf = (path: string): string => `http://127.0.0.1:${String(server.port)}${path}`;

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

test("download tries again after a server error, and keeps the answer that succeeds", async () => {
  const part = join(dir, "flaky.part");
  await download(urlOf("/flaky.tar.gz"), part, QUICK);
  expect(await readFile(part, "utf8")).toBe("archive bytes");
  expect(requestsFor("/flaky.tar.gz")).toBe(TWICE);
});

test("download refuses a server that keeps failing, after its last attempt", async () => {
  const error = await rejection(download(urlOf("/down.tar.gz"), join(dir, "down.part"), QUICK));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining("500"));
  expect(requestsFor("/down.tar.gz")).toBe(TRIES);
});

test("download refuses a missing file at once, since asking again cannot help", async () => {
  const error = await rejection(
    download(urlOf("/missing.tar.gz"), join(dir, "missing.part"), QUICK),
  );
  expect(error).toHaveProperty("message", expect.stringContaining("404"));
  expect(requestsFor("/missing.tar.gz")).toBe(ONCE);
});

/** A local port nothing listens on: one a server just let go of. */
const freePort = async (): Promise<number> => {
  const probe = serve({ fetch: () => new HttpResponse(""), hostname: "127.0.0.1", port: 0 });
  const { port } = probe;
  await probe.stop(true);
  if (typeof port !== "number") {
    throw new TypeError("the probe server had no port");
  }
  return port;
};

test("download tries again when the host refuses the connection, and gets the file once it is up", async () => {
  const port = await freePort();
  const part = join(dir, "late.part");
  const started: ReturnType<typeof serve>[] = [];
  /** The host comes up while the download waits to try again. */
  const comeUp = async (): Promise<void> => {
    await Promise.resolve();
    started.push(
      serve({ fetch: () => new HttpResponse("late bytes"), hostname: "127.0.0.1", port }),
    );
  };
  try {
    await download(`http://127.0.0.1:${String(port)}/late.tar.gz`, part, {
      sleep: comeUp,
      tries: TRIES,
    });
  } finally {
    const [late] = started;
    if (late) {
      await late.stop(true);
    }
  }
  expect(await readFile(part, "utf8")).toBe("late bytes");
});

test("download refuses a host that never takes the connection, naming the url", async () => {
  const url = `http://127.0.0.1:${String(await freePort())}/gone.tar.gz`;
  const error = await rejection(download(url, join(dir, "gone.part"), QUICK));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).toHaveProperty("message", expect.stringContaining(url));
});

test("download tries again when the body breaks off, and keeps the whole file", async () => {
  const part = join(dir, "cut.part");
  await download(urlOf("/cut.tar.gz"), part, QUICK);
  expect(await readFile(part, "utf8")).toBe("archive bytes");
  expect(requestsFor("/cut.tar.gz")).toBe(TWICE);
});

test("download tells a failure a retry may cure from one it cannot", async () => {
  const missing = await rejection(
    download(urlOf("/missing-once.tar.gz"), join(dir, "missing-once.part"), { tries: 1 }),
  );
  const down = await rejection(
    download(urlOf("/down-once.tar.gz"), join(dir, "down-once.part"), { tries: 1 }),
  );
  expect(missing).not.toBeInstanceOf(DownloadError);
  expect(down).toHaveProperty("cause", expect.any(DownloadError));
});

test("download refuses at once a file it cannot write to the local disk", async () => {
  const part = join(dir, "taken.part");
  await mkdir(part);
  const error = await rejection(download(urlOf("/local.tar.gz"), part, QUICK));
  expect(error).toBeInstanceOf(RefusalError);
  expect(error).not.toBeInstanceOf(DownloadError);
  expect(error).toHaveProperty("message", expect.stringContaining(part));
  expect(requestsFor("/local.tar.gz")).toBe(ONCE);
});

/** An error as a failed system call reports it: its code, the call, and the path it names. */
const systemError = (code: string, syscall: string, path?: string): Error =>
  Object.assign(new Error(`${syscall} failed: ${code}`), { code, path, syscall });

test("only a failure that names the file being written counts as local, and is not retried", () => {
  const part = join(dir, "named.part");
  const full = systemError("ENOSPC", "write", part);
  const reset = systemError("ECONNRESET", "read", urlOf("/named.tar.gz"));
  const socket = systemError("ECONNRESET", "read");
  expect(isLocalWriteFailure(full, part)).toBe(true);
  expect(isLocalWriteFailure(reset, part)).toBe(false);
  expect(isLocalWriteFailure(socket, part)).toBe(false);
});

test("download waits as long as a host that answers 429 asks, then tries again", async () => {
  const part = join(dir, "busy.part");
  const waits: number[] = [];
  const recorded = async (ms: number): Promise<void> => {
    waits.push(ms);
    await Promise.resolve();
  };
  await download(urlOf("/busy.tar.gz"), part, { firstWaitMs: ONCE, sleep: recorded, tries: TRIES });
  expect(await readFile(part, "utf8")).toBe("archive bytes");
  expect(waits).toEqual([ASKED_SECONDS * MS_PER_SECOND]);
});

test("download tries again after 408, which says the host gave up waiting", async () => {
  const part = join(dir, "slow.part");
  await download(urlOf("/slow.tar.gz"), part, QUICK);
  expect(await readFile(part, "utf8")).toBe("archive bytes");
  expect(requestsFor("/slow.tar.gz")).toBe(TWICE);
});

test("download refuses at once a file the host forbids, since asking again cannot help", async () => {
  const error = await rejection(
    download(urlOf("/forbidden.tar.gz"), join(dir, "forbidden.part"), QUICK),
  );
  expect(error).not.toBeInstanceOf(DownloadError);
  expect(error).toHaveProperty("message", expect.stringContaining("403"));
  expect(requestsFor("/forbidden.tar.gz")).toBe(ONCE);
});

const NOW_MS = Date.parse("2026-01-01T12:00:00Z");
const NO_WAIT = 0;
const TWO_MINUTES_MS = 120_000;

test("a Retry-After is read as seconds or as an HTTP date, and anything else asks for no wait", () => {
  expect(retryAfterMsOf("120", NOW_MS)).toBe(TWO_MINUTES_MS);
  expect(retryAfterMsOf("Thu, 01 Jan 2026 12:02:00 GMT", NOW_MS)).toBe(TWO_MINUTES_MS);
  expect(retryAfterMsOf("Thu, 01 Jan 2026 11:00:00 GMT", NOW_MS)).toBe(NO_WAIT);
  expect(retryAfterMsOf("soon", NOW_MS)).toBe(NO_WAIT);
  expect(retryAfterMsOf("-5", NOW_MS)).toBe(NO_WAIT);
  expect(retryAfterMsOf(new Headers().get("retry-after"), NOW_MS)).toBe(NO_WAIT);
});
