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
import { chmod, lstat, mkdir, open, stat, symlink, utimes } from "node:fs/promises";
import { dirname, join } from "node:path/posix";
import { RefusalError } from "./lib";

const NONE = 0;
const SHOWN = 10;
const PARENT = -1;
const NEXT = 1;

interface Link {
  readonly path: string;
  readonly target: string;
}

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

/**
 * Why the entry cannot be written into `dest`: something is at its path already, or one of the
 * directories above it is a link or a file. A layer never replaces a file of another layer, and
 * never writes through a link.
 */
const conflictOf = async (dest: string, path: string): Promise<string[]> => {
  if ((await presence(join(dest, path))) !== "none") {
    return [path];
  }
  const names = path.split("/").slice(NONE, PARENT);
  const above = names.map((_name, index) => names.slice(NONE, index + NEXT).join("/"));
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

/** Lists the entries and refuses the archive before anything is written. */
const checkArchive = async (archive: string, dest: string): Promise<void> => {
  const seen = new Set<string>();
  const conflicts: string[] = [];
  await eachEntry(archive, async (entry, content) => {
    await drain(content);
    checkEntry(entry, archive);
    if (seen.has(entry.name)) {
      throw new RefusalError(`${archive}: entry \`${entry.name}\` appears more than once`);
    }
    seen.add(entry.name);
    conflicts.push(...(await conflictOf(dest, entry.name)));
  });
  if (conflicts.length > NONE) {
    const shown = conflicts.slice(NONE, SHOWN).join(", ");
    throw new RefusalError(
      `${archive} holds ${String(conflicts.length)} paths that are already in ${dest}, ` +
        `so two layers would own them: ${shown}`,
    );
  }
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

/** Whether a link's target, relative to the link, is a directory: Windows needs to know. */
const linkType = async (dest: string, link: Readonly<Link>): Promise<"dir" | "file"> => {
  try {
    const found = await stat(join(dest, dirname(link.path), link.target));
    if (found.isDirectory()) {
      return "dir";
    }
    return "file";
  } catch {
    return "file";
  }
};

/** Makes the links one after another, so that a link to a link finds its target's kind. */
const makeLinks = async (dest: string, links: readonly Link[]): Promise<void> => {
  const [link, ...rest] = links;
  if (link) {
    const at = join(dest, link.path);
    await mkdir(dirname(at), { recursive: true });
    await symlink(link.target, at, await linkType(dest, link));
    await makeLinks(dest, rest);
  }
};

/**
 * Unpacks a layer archive into `dest`, beside the layers already there, and returns its number of
 * entries. The archive is refused, and nothing written, when one of its paths is already in
 * `dest`, or an entry is not a plain file or a link that stays inside the tree. Links are made
 * last, so that no file is written through a link of the same archive.
 */
export const unpackLayer = async (archive: string, dest: string): Promise<number> => {
  await mkdir(dest, { recursive: true });
  await checkArchive(archive, dest);
  const links: Link[] = [];
  const count = await eachEntry(archive, async (entry, content) => {
    if (entry.type === "symlink") {
      await drain(content);
      links.push({ path: entry.name, target: entry.linkname });
      return;
    }
    await writeEntry(dest, entry, content);
  });
  await makeLinks(dest, links);
  return count;
};
