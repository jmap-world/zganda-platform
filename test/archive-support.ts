// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path/posix";
import type { PackRequest } from "../src/archive";
import { createGzip } from "node:zlib";
import { createWriteStream } from "node:fs";
import { pack } from "tar-stream";
import { permissionsOf } from "../src/tar-entries";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";

export const EPOCH = 1_767_225_600;
export const EXECUTABLE = 0o755;
export const PLAIN = 0o644;
const PER_DIRECTORY = 100;

/** What a promise rejects with; fails the test when it resolves. */
export const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

const made = await mkdtemp(join(tmpdir(), "archive-test-"));
const root = await realpath(made);

/** Removes every directory `tempDir` made. */
export const removeTemp = async (): Promise<void> => {
  await rm(root, { recursive: true });
};

/** A fresh directory that `removeTemp` removes. */
export const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(root, "case-"));
  return dir;
};

/** Path → content of the regular files of the sample tree. */
export const SAMPLE: Readonly<Record<string, string>> = {
  "bin/tool": "#!/bin/sh\necho tool\n",
  "include/a/deeply/nested/directory/whose/path/is/longer/than/one/hundred/bytes/in/all/header.h":
    "#pragma once\n",
  "lib/libdemo.so.1": "\u007FELF not really\n",
  "lib/pkgconfig/demo.pc": "prefix=/opt/demo\n",
  "share/données/Ü.txt": "Unicode name\n",
  "share/empty": "",
};

/** Path → target of the symbolic links of the sample tree. */
export const LINKS: Readonly<Record<string, string>> = { "lib/libdemo.so": "libdemo.so.1" };

/** Writes the files under `prefix`, each with its directories. */
export const writeFiles = async (
  prefix: string,
  files: Readonly<Record<string, string>>,
): Promise<void> => {
  await Promise.all(
    Object.entries(files).map(async ([path, content]: readonly [string, string]) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await writeFile(join(prefix, path), content);
    }),
  );
};

/** Writes the sample tree under `prefix` and returns its paths, sorted. */
export const writeSample = async (prefix: string): Promise<string[]> => {
  await writeFiles(prefix, SAMPLE);
  await chmod(join(prefix, "bin/tool"), EXECUTABLE);
  await chmod(join(prefix, "lib/pkgconfig/demo.pc"), PLAIN);
  await Promise.all(
    Object.entries(LINKS).map(async ([path, target]: readonly [string, string]) => {
      await symlink(target, join(prefix, path));
    }),
  );
  return [...Object.keys(SAMPLE), ...Object.keys(LINKS)].toSorted();
};

/** A request to pack the base layer. */
export const request = (prefix: string, files: readonly string[], out: string): PackRequest => ({
  epoch: EPOCH,
  files,
  layer: "base",
  out,
  prefix,
});

/** Sets the times of the files to now. */
export const touch = async (prefix: string, paths: readonly string[]): Promise<void> => {
  const now = new Date();
  await Promise.all(
    paths.map(async (path) => {
      await utimes(join(prefix, path), now, now);
    }),
  );
};

/** The content and the modification time, in milliseconds, of each file. */
export const readBack = async (
  dest: string,
  paths: readonly string[],
): Promise<(readonly [string, number])[]> => {
  const found = await Promise.all(
    paths.map(async (path) => {
      const [content, info] = await Promise.all([
        readFile(join(dest, path), "utf8"),
        stat(join(dest, path)),
      ]);
      return [content, info.mtimeMs] as const;
    }),
  );
  return found;
};

/** Whether each path is a link, and its target. */
export const linksAt = async (
  dest: string,
  paths: readonly string[],
): Promise<(readonly [boolean, string])[]> => {
  const found = await Promise.all(
    paths.map(async (path) => {
      const [info, target] = await Promise.all([
        lstat(join(dest, path)),
        readlink(join(dest, path)),
      ]);
      return [info.isSymbolicLink(), target] as const;
    }),
  );
  return found;
};

/** The permissions of each path under `dest`. */
export const modesIn = async (dest: string, paths: readonly string[]): Promise<number[]> => {
  const found = await Promise.all(
    paths.map(async (path) => {
      const info = await stat(join(dest, path));
      return permissionsOf(info.mode);
    }),
  );
  return found;
};

/** An entry of a hand-made archive. */
export interface RawEntry {
  readonly name: string;
  readonly content?: string;
  readonly linkname?: string;
}

/**
 * Writes a gzipped tar archive holding the entries as given, links where `linkname` is set, for
 * archives that `packLayer` refuses to make.
 */
export const writeRawArchive = async (out: string, entries: readonly RawEntry[]): Promise<void> => {
  const tar = pack();
  const written = pipeline(tar, createGzip(), createWriteStream(out));
  for (const entry of entries) {
    if (typeof entry.linkname === "string") {
      tar.entry({ linkname: entry.linkname, name: entry.name, type: "symlink" });
    } else {
      tar.entry({ name: entry.name }, entry.content ?? "");
    }
  }
  tar.finalize();
  await written;
};

/** Writes `count` empty files in directories of a hundred and returns their paths. */
export const manyFiles = async (prefix: string, count: number): Promise<string[]> => {
  const paths = Array.from({ length: count }, (_unused, index) => {
    const dir = Math.floor(index / PER_DIRECTORY);
    return `d${String(dir)}/f${String(index)}`;
  });
  const directories = [...new Set(paths.map((path) => dirname(path)))];
  await Promise.all(
    directories.map(async (dir) => {
      await mkdir(join(prefix, dir));
    }),
  );
  await Promise.all(
    paths.map(async (path) => {
      await writeFile(join(prefix, path), "");
    }),
  );
  return paths;
};
