// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type EntryContent,
  type EntryInfo,
  checkEntryPath,
  checkLinkTarget,
  eachEntry,
  permissionsOf,
} from "./tar-entries";
import { RefusalError, inOrder } from "./lib";
import { chmod, lstat, mkdir, open, stat, symlink, utimes } from "node:fs/promises";
import { dirname, join, normalize } from "node:path/posix";

const NONE = 0;
const SHOWN = 10;
const PARENT = -1;
const NEXT = 1;

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** Whether something is at a path, and whether it is a directory, without following a link. */
const presence = async (path: string): Promise<"none" | "directory" | "other"> => {
  try {
    const found = await lstat(path);
    if (found.isDirectory()) {
      return "directory";
    }
    return "other";
  } catch (error) {
    if (isMissing(error)) {
      return "none";
    }
    throw error;
  }
};

/**
 * Reads an entry's content to its end, which the reader needs before it moves to the next entry,
 * and returns its length.
 */
const drain = async (content: EntryContent): Promise<number> => {
  let length = 0;
  for await (const chunk of content) {
    length += chunk.length;
  }
  return length;
};

/** Refuses an entry that is not a file or a link, or whose path or target is unsafe. */
const checkEntry = (entry: Readonly<EntryInfo>, where: string): void => {
  checkEntryPath(entry.name, where);
  if (entry.type === "symlink") {
    checkLinkTarget(entry.name, entry.linkname, where);
  } else if (entry.type !== "file") {
    throw new RefusalError(`${where}: entry \`${entry.name}\` is a ${entry.type}`);
  }
};

/** The directories above a path, each as a path. */
const ancestorsOf = (path: string): string[] => {
  const names = path.split("/").slice(NONE, PARENT);
  return names.map((_name, index) => names.slice(NONE, index + NEXT).join("/"));
};

/**
 * Why the entry cannot be written into `dest`: something is at its path already, or one of the
 * directories above it is a link or a file. A layer never replaces a file of another layer, and
 * never writes through a link.
 */
const conflictOf = async (dest: string, path: string): Promise<string[]> => {
  if ((await presence(join(dest, path))) !== "none") {
    return [path];
  }
  const above = ancestorsOf(path);
  const found = await Promise.all(
    above.map(async (dir) => {
      const kind = await presence(join(dest, dir));
      return kind;
    }),
  );
  return above
    .filter((_dir, index) => found[index] === "other")
    .map((dir) => `${path} (under ${dir}, which is not a directory)`);
};

/** What the check of an archive learnt: its directories and its links. */
interface ArchiveIndex {
  /** Every directory above an entry. */
  readonly directories: Readonly<Set<string>>;
  /** Link path → target, as stored. */
  readonly links: Readonly<Map<string, string>>;
}

/** Refuses the archive when any conflict was found, naming the first few. */
const refuseConflicts = (archive: string, dest: string, conflicts: readonly string[]): void => {
  if (conflicts.length > NONE) {
    const shown = conflicts.slice(NONE, SHOWN).join(", ");
    throw new RefusalError(
      `${archive} holds ${String(conflicts.length)} paths that are already in ${dest}, ` +
        `or that are both a file and a directory in it: ${shown}`,
    );
  }
};

/**
 * Lists the entries and refuses the archive before anything is written: when an entry is unsafe
 * or repeated, when a path is already in `dest`, or when the archive holds a path both as a file
 * or link and as a directory of another entry.
 */
const checkArchive = async (archive: string, dest: string): Promise<ArchiveIndex> => {
  const seen = new Set<string>();
  const directories = new Set<string>();
  const links = new Map<string, string>();
  const conflicts: string[] = [];
  await eachEntry(archive, async (entry, content) => {
    await drain(content);
    checkEntry(entry, archive);
    if (seen.has(entry.name)) {
      throw new RefusalError(`${archive}: entry \`${entry.name}\` appears more than once`);
    }
    seen.add(entry.name);
    for (const dir of ancestorsOf(entry.name)) {
      directories.add(dir);
    }
    if (entry.type === "symlink") {
      links.set(entry.name, entry.linkname);
    }
    conflicts.push(...(await conflictOf(dest, entry.name)));
  });
  conflicts.push(...[...seen].filter((name) => directories.has(name)));
  refuseConflicts(archive, dest, conflicts);
  return { directories, links };
};

/** Writes one file entry; `wx` refuses a file that appeared since the check. */
const writeEntry = async (
  dest: string,
  entry: Readonly<EntryInfo>,
  content: EntryContent,
): Promise<void> => {
  const path = join(dest, entry.name);
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, "wx");
  try {
    for await (const chunk of content) {
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
  await chmod(path, permissionsOf(entry.mode));
  const time = new Date(entry.mtimeMs);
  await utimes(path, time, time);
};

/** What a link's target is on disk, in a layer unpacked before: a directory or not. */
const kindOnDisk = async (path: string): Promise<"dir" | "file"> => {
  try {
    const found = await stat(path);
    if (found.isDirectory()) {
      return "dir";
    }
    return "file";
  } catch {
    return "file";
  }
};

/**
 * Whether a link points to a directory, which Windows must be told when the link is made. The
 * archive decides for a target inside it, following links of the archive, so that the order in
 * which links are made does not matter; a target outside it is looked up in `dest`.
 */
const linkType = async (
  dest: string,
  index: Readonly<ArchiveIndex>,
  path: string,
): Promise<"dir" | "file"> => {
  const visited = new Set<string>();
  let current = path;
  while (index.links.has(current) && !visited.has(current)) {
    visited.add(current);
    current = normalize(join(dirname(current), index.links.get(current) ?? ""));
  }
  if (index.directories.has(current)) {
    return "dir";
  }
  const kind = await kindOnDisk(join(dest, current));
  return kind;
};

/** Makes the links one after another, and returns their paths. */
const makeLinks = async (dest: string, index: Readonly<ArchiveIndex>): Promise<string[]> => {
  const made = inOrder([...index.links], async ([path, target]: readonly [string, string]) => {
    const at = join(dest, path);
    await mkdir(dirname(at), { recursive: true });
    await symlink(target, at, await linkType(dest, index, path));
    return path;
  });
  const paths: string[] = [];
  for await (const path of made) {
    paths.push(path);
  }
  return paths;
};

/**
 * Unpacks a layer archive into `dest`, beside the layers already there, and returns its number of
 * entries. The archive is refused, and nothing written, when one of its paths is already in
 * `dest`, or an entry is not a plain file or a link that stays inside the tree. Links are made
 * last, so that no file is written through a link of the same archive.
 */
export const unpackLayer = async (archive: string, dest: string): Promise<number> => {
  await mkdir(dest, { recursive: true });
  const index = await checkArchive(archive, dest);
  const count = await eachEntry(archive, async (entry, content) => {
    if (entry.type === "symlink") {
      await drain(content);
      return;
    }
    await writeEntry(dest, entry, content);
  });
  await makeLinks(dest, index);
  return count;
};
