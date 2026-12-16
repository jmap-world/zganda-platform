// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The weekly cold rebuild's check that a layer reproduces: the archive built from nothing must be
 * the archive published for the same identity, byte for byte, but for one recorded tolerance.
 */

import { type EntryContent, type EntryInfo, eachEntry } from "./tar-entries";
import { Buffer } from "node:buffer";
import { CryptoHasher } from "bun";
import { basename } from "node:path/posix";
import { sha256File } from "./lib";

const NONE = 0;
const EVEN = 2;
/** The magic at the start of an `ar` archive, which a `.lib` of MSVC's librarian is. */
const AR_MAGIC = "!<arch>\n";
/** An `ar` member's header: name, date, owner, group, mode, size, and the two end bytes. */
const AR_HEADER = 60;
const AR_SIZE_AT = 48;
const AR_SIZE_LENGTH = 10;
/** A COFF object's file header, and where its `TimeDateStamp` lies in it. */
const COFF_HEADER = 20;
const COFF_STAMP_AT = 4;
const COFF_STAMP_END = 8;
/** `IMAGE_FILE_MACHINE_ARM64`, 0xAA64, as its two little-endian bytes: 0x64, then 0xAA. */
const ARM64_LOW = 100;
const ARM64_HIGH = 170;
const SECOND = 1;
const DECIMAL = 10;

/** The layer and key an archive is of, which decide whether a tolerance applies to it. */
export interface ArchiveOf {
  readonly layer: string;
  readonly key: string;
}

/** Where a COFF object may start in a file, and how many bytes it has there. */
interface Span {
  readonly start: number;
  readonly size: number;
}

/**
 * Whether the archive is of the Windows on Arm media layer. `armasm64` has no reproducible-output
 * option, so each of FFmpeg's arm64 assembly objects keeps the time it was assembled in its COFF
 * `TimeDateStamp`, inside the `.lib` archives `lib /Brepro` otherwise makes reproducible. Its
 * objects are compared with that field zeroed; any other byte that differs still counts.
 * `docs/REGISTER.md` records the tolerance.
 */
const stampsTolerated = (of: Readonly<ArchiveOf>): boolean =>
  of.layer === "media" && of.key.startsWith("windows-arm64-");

/**
 * The span of each member of an `ar` archive, in order, as far as its headers can be read. The
 * bytes are given as a Latin-1 string, one character for each byte.
 */
const membersOf = (bytes: string): Span[] => {
  const members: Span[] = [];
  let header = AR_MAGIC.length;
  while (header + AR_HEADER <= bytes.length) {
    const at = header + AR_SIZE_AT;
    const size = Number.parseInt(bytes.slice(at, at + AR_SIZE_LENGTH).trim(), DECIMAL);
    if (!Number.isSafeInteger(size) || size < NONE) {
      return members;
    }
    members.push({
      size: Math.min(size, bytes.length - header - AR_HEADER),
      start: header + AR_HEADER,
    });
    header += AR_HEADER + size + (size % EVEN);
  }
  return members;
};

/** The spans that may hold a COFF object: each member of an `ar` archive, or the whole file. */
const objectsIn = (bytes: string): Span[] => {
  if (bytes.startsWith(AR_MAGIC)) {
    return membersOf(bytes);
  }
  return [{ size: bytes.length, start: NONE }];
};

const isArm64Object = (bytes: string, span: Readonly<Span>): boolean =>
  span.size >= COFF_HEADER &&
  bytes.codePointAt(span.start) === ARM64_LOW &&
  bytes.codePointAt(span.start + SECOND) === ARM64_HIGH;

/**
 * A file's bytes with the `TimeDateStamp` of every arm64 COFF object zeroed: the file itself
 * when it is one, and each member when it is an `ar` archive. Other bytes are left as they are.
 */
const withoutCoffStamps = (bytes: string): Uint8Array => {
  const copy = Buffer.from(bytes, "latin1");
  for (const span of objectsIn(bytes)) {
    if (isArm64Object(bytes, span)) {
      copy.fill(NONE, span.start + COFF_STAMP_AT, span.start + COFF_STAMP_END);
    }
  }
  return copy;
};

/** An entry's content: hashed as it streams, or read whole when its stamps are to be zeroed. */
const contentHash = async (content: EntryContent, zeroStamps: boolean): Promise<string> => {
  const hasher = new CryptoHasher("sha256");
  if (!zeroStamps) {
    for await (const chunk of content) {
      hasher.update(chunk);
    }
    return hasher.digest("hex");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of content) {
    chunks.push(chunk);
  }
  return hasher.update(withoutCoffStamps(Buffer.concat(chunks).toString("latin1"))).digest("hex");
};

/** Each entry's path → what makes it the same as another: kind, mode, time, link and content. */
const entriesOf = async (archive: string, zeroStamps: boolean): Promise<Map<string, string>> => {
  const found = new Map<string, string>();
  await eachEntry(archive, async (entry: Readonly<EntryInfo>, content) => {
    const sum = await contentHash(content, zeroStamps);
    found.set(entry.name, [entry.type, entry.mode, entry.mtimeMs, entry.linkname, sum].join(" "));
  });
  return found;
};

/** The paths, sorted, whose entries differ between two archives or are in one only. */
const differingIn = async (
  published: string,
  rebuilt: string,
  zeroStamps: boolean,
): Promise<string[]> => {
  const [before, after] = await Promise.all([
    entriesOf(published, zeroStamps),
    entriesOf(rebuilt, zeroStamps),
  ]);
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).toSorted();
};

const sameBytes = async (published: string, rebuilt: string): Promise<boolean> => {
  const [publishedSum, rebuiltSum] = await Promise.all([
    sha256File(published),
    sha256File(rebuilt),
  ]);
  return publishedSum === rebuiltSum;
};

/**
 * The paths, sorted, of the entries that differ between a published archive and its rebuild: in
 * content, kind, mode, time or link target, or present in only one of them. In the Windows on
 * Arm media layer the COFF objects' time stamps are not counted. When every entry is the same,
 * stamps and all, but the two files' bytes still differ, in a tar header field not read here or
 * in the gzip framing, the rebuilt archive's file name is given, so that no difference passes
 * unseen.
 */
export const compareArchives = async (
  published: string,
  rebuilt: string,
  of: Readonly<ArchiveOf>,
): Promise<string[]> => {
  if (await sameBytes(published, rebuilt)) {
    return [];
  }
  const differing = await differingIn(published, rebuilt, false);
  if (differing.length === NONE) {
    return [basename(rebuilt)];
  }
  if (!stampsTolerated(of)) {
    return differing;
  }
  return differingIn(published, rebuilt, true);
};
