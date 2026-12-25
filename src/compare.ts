// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The weekly cold rebuild's check that a layer reproduces: the archive built from nothing must be
 * the archive published for the same identity, byte for byte, but for one recorded tolerance.
 */

import { type EntryContent, type EntryInfo, eachEntry } from "./tar-entries";
import { Buffer } from "node:buffer";
import { CryptoHasher } from "bun";
import { TextDecoder } from "node:util";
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
const COFF_STAMP_LENGTH = 4;
/** `IMAGE_FILE_MACHINE_ARM64`, the first field of an arm64 COFF object, little-endian. */
const ARM64_MACHINE = 0xaa_64;
const LITTLE_ENDIAN = true;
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
 * option, so each arm64 assembly object of FFmpeg and dav1d keeps the time it was assembled in its
 * COFF `TimeDateStamp`, inside the `.lib` archives `lib /Brepro` otherwise makes reproducible. Its
 * objects are compared with that field zeroed; any other byte that differs still counts.
 * `docs/REGISTER.md` records the tolerance.
 */
const stampsTolerated = (of: Readonly<ArchiveOf>): boolean =>
  of.layer === "media" && of.key.startsWith("windows-arm64-");

/** The bytes from `start` to `end` as Latin-1 text, one character for each byte. */
const textOf = (bytes: Readonly<ArrayBuffer>, start: number, end: number): string =>
  new TextDecoder("latin1").decode(new Uint8Array(bytes).subarray(start, end));

/** The span of each member of an `ar` archive, in order, as far as its headers can be read. */
const membersOf = (bytes: Readonly<ArrayBuffer>): Span[] => {
  const members: Span[] = [];
  let header = AR_MAGIC.length;
  while (header + AR_HEADER <= bytes.byteLength) {
    const at = header + AR_SIZE_AT;
    const size = Number.parseInt(textOf(bytes, at, at + AR_SIZE_LENGTH).trim(), DECIMAL);
    if (!Number.isSafeInteger(size) || size < NONE) {
      return members;
    }
    members.push({
      size: Math.min(size, bytes.byteLength - header - AR_HEADER),
      start: header + AR_HEADER,
    });
    header += AR_HEADER + size + (size % EVEN);
  }
  return members;
};

/** The spans that may hold a COFF object: each member of an `ar` archive, or the whole file. */
const objectsIn = (bytes: Readonly<ArrayBuffer>): Span[] => {
  if (textOf(bytes, NONE, AR_MAGIC.length) === AR_MAGIC) {
    return membersOf(bytes);
  }
  return [{ size: bytes.byteLength, start: NONE }];
};

const isArm64Object = (bytes: Readonly<ArrayBuffer>, span: Readonly<Span>): boolean =>
  span.size >= COFF_HEADER &&
  new DataView(bytes).getUint16(span.start, LITTLE_ENDIAN) === ARM64_MACHINE;

/**
 * Where the `TimeDateStamp` of each arm64 COFF object in a file starts: one place when the file is
 * such an object, and one for each member that is when it is an `ar` archive.
 */
const coffStampsIn = (bytes: Readonly<ArrayBuffer>): number[] =>
  objectsIn(bytes)
    .filter((span) => isArm64Object(bytes, span))
    .map((span) => span.start + COFF_STAMP_AT);

/**
 * An entry's bytes, in a buffer that holds this entry alone and from its first byte. The constructor
 * copies them in one block; `Uint8Array.from` would first hold every byte as a number, and a static
 * library of 400 MB would then need more memory than a CI runner has.
 */
const wholeOf = async (content: EntryContent): Promise<Uint8Array<ArrayBuffer>> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of content) {
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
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
  const whole = await wholeOf(content);
  for (const stamp of coffStampsIn(whole.buffer)) {
    whole.fill(NONE, stamp, stamp + COFF_STAMP_LENGTH);
  }
  return hasher.update(whole).digest("hex");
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
