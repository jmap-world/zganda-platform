// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The weekly cold rebuild's check that a layer reproduces: the archive built from nothing must be
 * the archive published for the same identity, byte for byte.
 */

import { type EntryContent, type EntryInfo, eachEntry } from "./tar-entries";
import { CryptoHasher } from "bun";
import { basename } from "node:path/posix";
import { sha256File } from "./lib";

const NONE = 0;

/** What makes one entry the same as another: its kind, mode, time, link target and content. */
const fingerprintOf = async (
  entry: Readonly<EntryInfo>,
  content: EntryContent,
): Promise<string> => {
  const hasher = new CryptoHasher("sha256");
  for await (const chunk of content) {
    hasher.update(chunk);
  }
  return [entry.type, entry.mode, entry.mtimeMs, entry.linkname, hasher.digest("hex")].join(" ");
};

/** Each entry's path → its fingerprint. */
const entriesOf = async (archive: string): Promise<Map<string, string>> => {
  const found = new Map<string, string>();
  await eachEntry(archive, async (entry, content) => {
    found.set(entry.name, await fingerprintOf(entry, content));
  });
  return found;
};

/**
 * The paths, sorted, of the entries that differ between a published archive and its rebuild: in
 * content, kind, mode, time or link target, or present in only one of them. When every entry is
 * the same but the two files' bytes still differ, in a tar header field not read here or in the
 * gzip framing, the rebuilt archive's file name is given, so that no difference passes unseen.
 */
export const compareArchives = async (published: string, rebuilt: string): Promise<string[]> => {
  const [publishedSum, rebuiltSum] = await Promise.all([
    sha256File(published),
    sha256File(rebuilt),
  ]);
  if (publishedSum === rebuiltSum) {
    return [];
  }
  const [before, after] = await Promise.all([entriesOf(published), entriesOf(rebuilt)]);
  const paths = new Set([...before.keys(), ...after.keys()]);
  const differing = [...paths].filter((path) => before.get(path) !== after.get(path)).toSorted();
  if (differing.length === NONE) {
    return [basename(rebuilt)];
  }
  return differing;
};
