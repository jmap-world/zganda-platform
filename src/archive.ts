// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type ArchiveWriter, archiveWriter } from "./tar-writer";
import {
  type EntryContent,
  type EntryInfo,
  checkEntryPath,
  checkLinkTarget,
  eachEntry,
  isExecutable,
} from "./tar-entries";
import { RefusalError, inOrder, sha256File } from "./lib";
import { lstat, readlink } from "node:fs/promises";
import { CryptoHasher } from "bun";
import type { LayerName } from "./pins";
import { byCodeUnits } from "./tree";
import { join } from "node:path/posix";

export { addedFiles, snapshot } from "./layer-diff";
export { unpackLayer } from "./unpack";

const EXECUTABLE = 0o755;
const PLAIN = 0o644;
const NONE = 0;
const PREVIOUS = 1;
const NEXT = 1;

/** What an entry of a layer archive must read back as. */
interface Expected {
  readonly name: string;
  readonly type: "file" | "symlink";
  /** A file's SHA-256, or a link's target. */
  readonly content: string;
}

/** A layer's files, and where and how to pack them. */
export interface PackRequest {
  readonly layer: LayerName;
  /** The directory the paths of `files` are relative to. */
  readonly prefix: string;
  readonly files: readonly string[];
  /** The archive to write. */
  readonly out: string;
  /** The time, in seconds since the Unix epoch, that every entry carries. */
  readonly epoch: number;
}

/** The mode an entry is stored with: 0755 when any execute bit is set, else 0644. */
const modeOf = (mode: number): number => {
  if (isExecutable(mode)) {
    return EXECUTABLE;
  }
  return PLAIN;
};

/** Adds the symbolic link at `at` as the entry `name`, refusing one that leaves the tree. */
const addLinkAt = async (writer: ArchiveWriter, at: string, name: string): Promise<Expected> => {
  const link = await readlink(at);
  const target = link.replaceAll("\\", "/");
  checkLinkTarget(name, target, at);
  await writer.addLink({ linkname: target, mode: EXECUTABLE, name, type: "symlink" });
  return { content: target, name, type: "symlink" };
};

/** Adds one path of the prefix to the archive and returns what it must read back as. */
const addPath = async (
  writer: ArchiveWriter,
  request: Readonly<PackRequest>,
  name: string,
): Promise<Expected> => {
  checkEntryPath(name, `layer \`${request.layer}\``);
  const at = join(request.prefix, name);
  const found = await lstat(at);
  if (found.isSymbolicLink()) {
    const added = await addLinkAt(writer, at, name);
    return added;
  }
  if (!found.isFile()) {
    throw new RefusalError(`layer \`${request.layer}\`: ${at} is not a file or a symbolic link`);
  }
  const sum = await writer.addFile({ mode: modeOf(found.mode), name, size: found.size }, at);
  return { content: sum, name, type: "file" };
};

/** Adds the paths one after another, the order a tar archive is written in. */
const addInOrder = async (
  writer: ArchiveWriter,
  request: Readonly<PackRequest>,
  names: readonly string[],
): Promise<readonly Expected[]> => {
  const added: Expected[] = [];
  const entries = inOrder(names, async (name) => {
    const entry = await addPath(writer, request, name);
    return entry;
  });
  for await (const entry of entries) {
    added.push(entry);
  }
  return added;
};

/** The message of an error, for a refusal that wraps it. */
const reasonOf = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

/** Writes the archive and returns what each entry must read back as. */
const writeArchive = async (
  request: Readonly<PackRequest>,
  names: readonly string[],
): Promise<readonly Expected[]> => {
  const writer = archiveWriter(request.out, request.epoch);
  const adding = addInOrder(writer, request, names).then(
    async (expected) => {
      await writer.finish();
      return expected;
    },
    async (error: unknown) => {
      await writer.abort(error);
      if (error instanceof RefusalError) {
        throw error;
      }
      throw new RefusalError(
        `layer \`${request.layer}\`: cannot write ${request.out}: ${reasonOf(error)}`,
        { cause: error },
      );
    },
  );
  const expected = await adding;
  return expected;
};

const sumOf = async (content: EntryContent): Promise<string> => {
  const hasher = new CryptoHasher("sha256");
  for await (const chunk of content) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
};

/** What an entry read back holds: a file's SHA-256, or a link's target. */
const contentOf = async (entry: Readonly<EntryInfo>, content: EntryContent): Promise<string> => {
  const sum = await sumOf(content);
  if (entry.type === "symlink") {
    return entry.linkname;
  }
  return sum;
};

/** Reads the archive back and refuses it unless it holds exactly the expected entries, in order. */
const verify = async (out: string, expected: readonly Expected[]): Promise<void> => {
  let index = 0;
  const count = await eachEntry(out, async (entry, content) => {
    const got = await contentOf(entry, content);
    const { [index]: want } = expected;
    index += NEXT;
    if (!want || want.name !== entry.name || want.type !== entry.type || want.content !== got) {
      throw new RefusalError(`entry \`${entry.name}\` does not match what was packed`);
    }
  });
  if (count !== expected.length) {
    throw new RefusalError(`it holds ${String(count)} entries of ${String(expected.length)}`);
  }
};

/**
 * Packs a layer's files into a gzipped tar archive and returns its SHA-256 and its number of
 * entries. The archive depends only on the files' content: paths are sorted, every time is the
 * epoch, owners are 0 with no names, and a mode is 0755 if any execute bit is set and 0644
 * otherwise. Symbolic links are stored as links. The archive is then read back, and refused
 * unless every entry is there with the content packed: a damaged artefact must never reach a
 * registry. `afterWrite` runs between the two steps.
 */
export const packLayer = async (
  request: Readonly<PackRequest>,
  deps: Readonly<{ afterWrite?: (out: string) => Promise<void> }> = {},
): Promise<{ sha256: string; entries: number }> => {
  const { layer, out } = request;
  const names = request.files.toSorted(byCodeUnits);
  const repeated = names.filter((name, index) => names[index - PREVIOUS] === name);
  if (repeated.length > NONE) {
    throw new RefusalError(`layer \`${layer}\` lists ${repeated.join(", ")} more than once`);
  }
  const expected = await writeArchive(request, names);
  if (deps.afterWrite) {
    await deps.afterWrite(out);
  }
  await verify(out, expected).catch((error: unknown) => {
    throw new RefusalError(`layer \`${layer}\`: ${out} does not read back: ${reasonOf(error)}`, {
      cause: error,
    });
  });
  return { entries: expected.length, sha256: await sha256File(out) };
};
