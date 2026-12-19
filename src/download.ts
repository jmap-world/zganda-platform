// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Downloads over HTTP that are tried again when they fail in a way that may pass: a connection
 * that fails or stalls, a body that breaks off, or an answer of 408, 429 or a server error, with
 * the wait a `Retry-After` asks for. Every other answer is refused at once.
 */

import { RefusalError, messageOf } from "./lib";
import { type RetryOptions, retrying, retryingOnly } from "./retry";
import { fetch, write } from "bun";

const SUCCESS = 200;
const REDIRECTS = 300;
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERRORS = 500;
const NO_WAIT = 0;
const MS_PER_SECOND = 1000;
const SECONDS = /^\d+$/u;
/**
 * How long a request may go without a byte arriving, in its handshake, its headers or its body,
 * before it counts as broken and is tried again. Bun waits five minutes by default; a host that
 * sends nothing for a minute has dropped the transfer, and five such minutes at every attempt
 * would keep a job waiting for nothing.
 */
const IDLE_TIMEOUT_MS = 60_000;

/**
 * A download that failed in a way a later attempt may not: the host answered a server error, 408
 * or 429, or the connection failed before the body was whole. Any other refusal, such as a missing
 * file, a refused token or a full disk, stays the same however often it is asked. `retryAfterMs`
 * is the wait the host asked for in `Retry-After`, or 0.
 */
export class DownloadError extends RefusalError {
  public override name = "DownloadError";
  public readonly retryAfterMs: number;

  public constructor(
    message: string,
    options: Readonly<{ cause?: unknown; retryAfterMs?: number }> = {},
  ) {
    super(message, options);
    this.retryAfterMs = options.retryAfterMs ?? NO_WAIT;
  }
}

/** Whether a failure is one that `fetching` tries again. */
export const isDownloadFailure = (error: unknown): boolean => error instanceof DownloadError;

/** Whether an answer's status says that asking again later may succeed. */
const mayPassLater = (status: number): boolean =>
  status === REQUEST_TIMEOUT || status === TOO_MANY_REQUESTS || status >= SERVER_ERRORS;

/**
 * The wait a `Retry-After` header asks for, given as seconds or as an HTTP date (RFC 9110, section
 * 10.2.3), or 0 for a date already passed, a value that is neither, or no header.
 */
export const retryAfterMsOf = (header: string | null, nowMs: number): number => {
  const value = (header ?? "").trim();
  if (SECONDS.test(value)) {
    return Number(value) * MS_PER_SECOND;
  }
  const at = Date.parse(value);
  if (Number.isNaN(at)) {
    return NO_WAIT;
  }
  return Math.max(at - nowMs, NO_WAIT);
};

/** Whether writing `part` failed locally: Bun names that file, a broken transfer does not. */
export const isLocalWriteFailure = (error: unknown, part: string): boolean =>
  error instanceof Error && "path" in error && error.path === part;

/**
 * What a reader takes from a successful answer: its bytes as they arrive, its whole text, or its
 * body written to a file.
 */
export interface Answer {
  readonly chunks: () => AsyncIterable<Uint8Array>;
  readonly text: () => Promise<string>;
  readonly writeTo: (path: string) => Promise<number>;
}

/** The answer to a request for `url`, once it is a success; the refusal of any other. */
const answerOf = async (url: string): Promise<Answer> => {
  const response = await fetch(url, { redirect: "follow", timeout: IDLE_TIMEOUT_MS }).catch(
    (error: unknown) => {
      throw new DownloadError(`${url} could not be downloaded: ${messageOf(error)}`, {
        cause: error,
      });
    },
  );
  const { status } = response;
  if (mayPassLater(status)) {
    throw new DownloadError(`${url} answered ${String(status)}`, {
      retryAfterMs: retryAfterMsOf(response.headers.get("retry-after"), Date.now()),
    });
  }
  if (status < SUCCESS || status >= REDIRECTS) {
    throw new RefusalError(`${url} answered ${String(status)}; check the url`);
  }
  return {
    chunks: (): AsyncIterable<Uint8Array> => {
      if (response.body === null) {
        throw new RefusalError(`${url}: the answer has no body`);
      }
      return response.body;
    },
    text: async (): Promise<string> => {
      const read = await response.text();
      return read;
    },
    writeTo: async (path: string): Promise<number> => {
      const written = await write(path, response);
      return written;
    },
  };
};

/**
 * Requests `url` and reads its answer with `read`, trying again until the attempts run out when the
 * connection fails, the host answers a server error, 408 or 429, or the body breaks off: `read`
 * failing with anything but a `RefusalError` counts as a broken body. Any other answer, or a
 * refusal `read` throws, such as a failed write of a local file, is refused at once: asking again
 * cannot change it.
 */
export const fetching = async <Result>(
  url: string,
  read: (answer: Answer) => Promise<Result>,
  retry: Readonly<RetryOptions> = {},
): Promise<Result> => {
  const result = await retrying(
    `downloading ${url}`,
    async () => {
      const answer = await answerOf(url);
      const value = await read(answer).catch((error: unknown) => {
        if (error instanceof RefusalError) {
          throw error;
        }
        throw new DownloadError(`${url} could not be downloaded: ${messageOf(error)}`, {
          cause: error,
        });
      });
      return value;
    },
    retryingOnly(isDownloadFailure, retry),
  );
  return result;
};

/**
 * Downloads a file to `part`, and refuses an answer that is not a success. What `fetching` tries
 * again is tried again here; a failed write of `part` is refused at once.
 */
export const download = async (
  url: string,
  part: string,
  retry: Readonly<RetryOptions> = {},
): Promise<void> => {
  await fetching(
    url,
    async (answer) => {
      await answer.writeTo(part).catch((error: unknown) => {
        if (!isLocalWriteFailure(error, part)) {
          throw error;
        }
        throw new RefusalError(`${part} could not be written: ${messageOf(error)}`, {
          cause: error,
        });
      });
    },
    retry,
  );
};
