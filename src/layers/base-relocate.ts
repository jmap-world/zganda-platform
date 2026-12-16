// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { mapInBatches, startsWithAny } from "../lib";
import { availableParallelism } from "node:os";
import { file } from "bun";
import { join } from "node:path/posix";
import { namesOf } from "../build-paths";

/**
 * Makes the package files of the base layer find the prefix from where the layer is unpacked:
 * pkg-config files from their own location, CMake package files through the variable they set.
 */

const PC = ".pc";
const PC_PREFIX = `\${pcfiledir}/../..`;
const CMAKE_DIRS: readonly string[] = ["lib/cmake/", "share/cmake/"];
const CMAKE = ".cmake";
const CMAKE_PREFIX = "_IMPORT_PREFIX";
const DRIVE = /^(?<letter>[A-Za-z]):(?<rest>\/.*)$/u;

/**
 * The spellings of one name of the prefix: as given and, on Windows, with the drive letter in
 * either case and as MSYS2's `/d/...`.
 */
const driveSpellings = (name: string): string[] => {
  const drive = DRIVE.exec(name);
  if (!drive) {
    return [name];
  }
  const { letter = "", rest = "" } = drive.groups ?? {};
  return [
    `${letter.toUpperCase()}:${rest}`,
    `${letter.toLowerCase()}:${rest}`,
    `/${letter.toLowerCase()}${rest}`,
  ];
};

/**
 * Every spelling of the prefix a package file may hold: each of its names, the long one CMake
 * builds are given on Windows included, in each spelling of its drive.
 */
export const spellingsOf = (prefix: string): string[] =>
  namesOf(prefix).flatMap((name) => driveSpellings(name));

/**
 * Text with every spelling of the prefix replaced by `${pcfiledir}/../..`, which pkg-config and
 * pkgconf expand to the directory two levels above the file: the prefix, from `lib/pkgconfig` and
 * `share/pkgconfig` alike.
 */
export const relocatePc = (text: string, prefix: string): string => {
  let done = text;
  for (const spelling of spellingsOf(prefix)) {
    done = done.replaceAll(spelling, PC_PREFIX);
  }
  return done;
};

/**
 * A CMake package file with every spelling of the prefix replaced by `${_IMPORT_PREFIX}`, the
 * variable the file sets to the prefix it was found under. A package that found a dependency
 * through pkg-config writes the dependency's absolute path into its targets; FreeType does so
 * for Brotli. A file that does not set the variable is left as it is, for the relocation check
 * to report.
 */
export const relocateCmake = (text: string, prefix: string): string => {
  if (!text.includes(CMAKE_PREFIX)) {
    return text;
  }
  let done = text;
  for (const spelling of spellingsOf(prefix)) {
    done = done.replaceAll(spelling, `\${${CMAKE_PREFIX}}`);
  }
  return done;
};

const isCmakePackage = (path: string): boolean =>
  path.endsWith(CMAKE) && startsWithAny(path, CMAKE_DIRS);

/** A pkg-config or CMake package file made to find the prefix from where it is unpacked. */
const relocated = (path: string, text: string, prefix: string): string => {
  if (path.endsWith(PC)) {
    return relocatePc(text, prefix);
  }
  return relocateCmake(text, prefix);
};

export const relocateAll = async (prefix: string, paths: readonly string[]): Promise<void> => {
  const packages = paths.filter((path) => path.endsWith(PC) || isCmakePackage(path));
  await mapInBatches(packages, availableParallelism(), async (path) => {
    const target = file(join(prefix, path));
    await target.write(relocated(path, await target.text(), prefix));
  });
};
