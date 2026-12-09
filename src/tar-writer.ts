// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, file } from "bun";
import { type Header, pack } from "tar-stream";
import { createGzip } from "node:zlib";
import { createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const MILLISECONDS = 1000;
const PLAIN = 0o644;
const NONE = 0;
const ONE_BYTE = 1;
const EMPTY = new Uint8Array();
/**
 * The best ratio that zlib has. A streaming gzip has no higher level: libdeflate's levels 10 to
 * 12 need the whole input in memory, and a layer can be several gigabytes.
 */
const GZIP_LEVEL = 9;
/**
 * In RFC 1952, byte 9 of a gzip member names the operating system that wrote it. zlib writes the
 * one it was built for, so the same layer would differ between platforms; 255 is "unknown".
 */
const GZIP_OS_OFFSET = 9;
const GZIP_OS_UNKNOWN = 255;

/** A tar entry's header, from the fields that vary and those every entry carries. */
const headerOf = (fields: Readonly<EntryFields>, epoch: number): Header => {
  const fixed: Header = {
    devmajor: 0,
    devminor: 0,
    gid: 0,
    gname: "",
    linkname: "",
    mode: PLAIN,
    mtime: new Date(epoch * MILLISECONDS),
    name: "",
    size: 0,
    type: "file",
    uid: 0,
    uname: "",
  };
  return Object.assign(fixed, fields);
};

/** The fields of a header that vary between entries. */
export interface EntryFields {
  readonly name: string;
  readonly mode: number;
  readonly type?: "file" | "symlink";
  readonly size?: number;
  readonly linkname?: string;
}

/** A promise, and the callback tar-stream calls when an entry is written or has failed. */
const entryWritten = (): {
  promise: Promise<boolean>;
  callback: (error?: Readonly<Error> | null) => void;
} => {
  const { promise, reject, resolve } = Promise.withResolvers<boolean>();
  const callback = (error?: Readonly<Error> | null): void => {
    if (error) {
      reject(error);
      return;
    }
    resolve(true);
  };
  return { callback, promise };
};

/** Writes entries to a gzipped tar archive, one after another. */
export interface ArchiveWriter {
  /** Streams a file into an entry and returns the SHA-256 of the bytes written. */
  readonly addFile: (fields: Readonly<EntryFields>, source: string) => Promise<string>;
  readonly addLink: (fields: Readonly<EntryFields>) => Promise<boolean>;
  /** Ends the archive and resolves once it is on disk, with its gzip system "unknown". */
  readonly finish: () => Promise<void>;
  /** Stops the archive, and resolves once nothing more is written. */
  readonly abort: (error: unknown) => Promise<void>;
}

/**
 * A writer of the archive at `out`. A file's content is streamed and hashed as it is written:
 * one layer file can be larger than a gigabyte, more than one read can return.
 */
export const archiveWriter = (out: string, epoch: number): ArchiveWriter => {
  const tar = pack();
  const written = pipeline(tar, createGzip({ level: GZIP_LEVEL }), createWriteStream(out));
  const addFile = async (fields: Readonly<EntryFields>, source: string): Promise<string> => {
    const hasher = new CryptoHasher("sha256");
    const done = entryWritten();
    const sink = tar.entry(headerOf(fields, epoch), done.callback);
    for await (const chunk of file(source).stream()) {
      hasher.update(chunk);
      if (!sink.write(chunk)) {
        await new Promise<boolean>((drained) => {
          sink.once("drain", () => {
            drained(true);
          });
        });
      }
    }
    sink.end(EMPTY);
    await done.promise;
    return hasher.digest("hex");
  };
  const addLink = async (fields: Readonly<EntryFields>): Promise<boolean> => {
    const done = entryWritten();
    tar.entry(headerOf(fields, epoch), done.callback);
    const ended = await done.promise;
    return ended;
  };
  const finish = async (): Promise<void> => {
    tar.finalize();
    await written;
    const handle = await open(out, "r+");
    await handle.write(Uint8Array.of(GZIP_OS_UNKNOWN), NONE, ONE_BYTE, GZIP_OS_OFFSET);
    await handle.close();
  };
  const abort = async (error: unknown): Promise<void> => {
    tar.destroy(new Error("packing stopped", { cause: error }));
    await written.catch(() => false);
  };
  return { abort, addFile, addLink, finish };
};
