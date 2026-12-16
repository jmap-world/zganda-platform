// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { basename, join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import { run } from "./lib";

/** The suffix of a zip archive. */
export const ZIP_ARCHIVE = ".zip";

/**
 * Unpacks a zip archive with Python's `zipfile`, which the build already pins and which keeps
 * every entry inside the target by dropping leading slashes and `..` parts from its name. A zip
 * archive has no top-level directory of its own, so its files go into a directory of `dest` named
 * after the archive, which is returned.
 */
export const unpackZip = async (archive: string, dest: string): Promise<string> => {
  const top = join(dest, basename(archive, ZIP_ARCHIVE));
  await mkdir(top, { recursive: true });
  await run(["python", "-m", "zipfile", "-e", archive, top]);
  return top;
};
