// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  MARK_EXCEPTIONS,
  type MarkException,
  type MarkScope,
  type Unmarked,
  splitByMarkExceptions,
} from "./mark-exceptions";
import { RefusalError, mapInBatches, run } from "../lib";
import { availableParallelism } from "node:os";
import { featuresByObject } from "./llvm";
import { join } from "node:path/posix";
import process from "node:process";

/**
 * A program on x64 Linux carries IBT and SHSTK only when every object it links carries them, and
 * the hardening check of binaries sees only the program, long after the archive that dropped the
 * mark was built. Every object of every archive a layer adds is read here instead, so that the
 * layer that built the object is the one refused. An object assembled without the variant's
 * flags is the usual cause: assembly gets no mark from the compiler.
 */

const ARCHIVE = ".a";
const NONE = 0;
const WANTED: readonly string[] = ["IBT", "SHSTK"];

/** The features `wanted` that each ELF object of the archive lacks, from its notes. */
export const unmarkedIn = (
  file: string,
  printed: string,
  wanted: readonly string[] = WANTED,
): Unmarked[] =>
  featuresByObject(printed).flatMap(({ member, features }) => {
    const missing = wanted.filter((feature) => !features.includes(feature));
    if (missing.length === NONE) {
      return [];
    }
    return [{ file, member, missing }];
  });

/** The objects of the archives among `paths`, relative to `prefix`, that lack a wanted mark. */
export const findUnmarked = async (
  prefix: string,
  paths: readonly string[],
  readobj: string,
): Promise<Unmarked[]> => {
  const archives = paths.filter((path) => path.endsWith(ARCHIVE));
  const found = await mapInBatches(archives, availableParallelism(), async (path) => {
    const printed = await run([readobj, "--notes", join(prefix, path)]);
    return unmarkedIn(path, printed);
  });
  return found.flat();
};

/**
 * Refuses a layer of which an archive's object lacks a mark that no exception excuses, and an
 * exception that excuses nothing, naming each. What an exception excuses is printed, so that the
 * log shows it.
 */
export const refuseUnmarked = (
  where: MarkScope,
  found: readonly Unmarked[],
  exceptions: readonly MarkException[] = MARK_EXCEPTIONS,
): void => {
  const { refused, tolerated, unused } = splitByMarkExceptions(found, where, exceptions);
  for (const { file, member, missing } of tolerated) {
    process.stdout.write(`tolerated: ${member} in ${file} lacks ${missing.join(", ")}\n`);
  }
  if (refused.length > NONE) {
    const named = refused.map((entry) => `${entry.member} (${entry.missing.join(", ")})`);
    throw new RefusalError(
      `layer \`${where.layer}\` holds objects without the platform's control-flow marks: ${named.join(", ")}`,
    );
  }
  if (unused.length > NONE) {
    const named = unused.map((entry) => `${entry.feature} in ${entry.file}`).join("; ");
    throw new RefusalError(
      `layer \`${where.layer}\` built for ${where.os} ${where.arch} lacks no mark these exceptions excuse: ${named}; remove them from MARK_EXCEPTIONS`,
    );
  }
};
