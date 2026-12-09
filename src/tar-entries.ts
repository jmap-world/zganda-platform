// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { dirname, join, normalize } from "node:path/posix";
import { RefusalError } from "./lib";
import { createGunzip } from "node:zlib";
import { createReadStream } from "node:fs";
import { extract } from "tar-stream";
import { pipeline } from "node:stream/promises";

/** One entry of a tar archive, as the layer code reads it. */
export interface EntryInfo {
  /** The path, relative to the archive's root, with `/` between names. */
  readonly name: string;
  /** `file`, `symlink`, or the kind of anything else the archive holds. */
  readonly type: string;
  /** A link's target; empty for anything else. */
  readonly linkname: string;
  readonly mode: number;
  /** The modification time, in milliseconds since the Unix epoch. */
  readonly mtimeMs: number;
}

export type EntryContent = Readonly<AsyncIterable<Uint8Array>>;

const PERMISSION_RANGE = 0o1000;
/** The execute bits of the owner, the group and everyone else. */
const OWNER_EXECUTE = 0o100;
const GROUP_EXECUTE = 0o10;
const OTHER_EXECUTE = 0o1;
const EXECUTE_BITS = [OWNER_EXECUTE, GROUP_EXECUTE, OTHER_EXECUTE] as const;
const NEXT = 1;
const ODD = 2;
const SET = 1;

/** The permission bits of a mode, without the file type or the setuid, setgid and sticky bits. */
export const permissionsOf = (mode: number): number => mode % PERMISSION_RANGE;

/** Whether a mode lets its owner, its group or anyone else execute the file. */
export const isExecutable = (mode: number): boolean =>
  EXECUTE_BITS.some((bit) => Math.floor(mode / bit) % ODD === SET);

/** Refuses a path that is empty, absolute, or that has `.`, `..` or `\` in it. */
export const checkEntryPath = (path: string, where: string): void => {
  const names = path.split("/");
  if (path.includes("\\") || names.some((name) => name === "" || name === "." || name === "..")) {
    throw new RefusalError(`${where}: \`${path}\` is not a plain relative path`);
  }
};

/** Refuses a link target that is absolute or that leads out of the tree the link is in. */
export const checkLinkTarget = (path: string, target: string, where: string): void => {
  const resolved = normalize(join(dirname(path), target));
  if (
    target.startsWith("/") ||
    /^[A-Za-z]:/u.test(target) ||
    resolved === ".." ||
    resolved.startsWith("../")
  ) {
    throw new RefusalError(
      `${where}: the link \`${path}\` points to \`${target}\`, outside the tree; make it relative`,
    );
  }
};

/** The chunks of an entry's content, which tar-stream does not type. */
const bytesOf = async function* bytesOf(
  content: Readonly<AsyncIterable<unknown>>,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of content) {
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError("tar-stream gave a chunk that is not bytes");
    }
    yield chunk;
  }
};

/**
 * Calls `onEntry` for each entry of a gzipped tar archive, in order, and returns how many there
 * were. `onEntry` must read the content to its end before it returns. A truncated or damaged
 * archive rejects.
 */
export const eachEntry = async (
  archive: string,
  onEntry: (entry: Readonly<EntryInfo>, content: EntryContent) => Promise<void>,
): Promise<number> => {
  const reader = extract();
  const read = pipeline(createReadStream(archive), createGunzip(), reader);
  const iterate = async (): Promise<number> => {
    let count = 0;
    for await (const entry of reader) {
      const { linkname, mode, mtime, name, type } = entry.header;
      const info = { linkname: linkname || "", mode, mtimeMs: mtime.getTime(), name, type };
      await onEntry(info, bytesOf(entry));
      count += NEXT;
    }
    return count;
  };
  const [, count] = await Promise.all([read, iterate()]);
  return count;
};
