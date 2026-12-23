// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { Glob, file } from "bun";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { mapInBatches } from "../lib";
import { namesOf } from "../build-paths";

/**
 * Makes the package files of the base layer find the prefix from where the layer is unpacked:
 * pkg-config files from their own location, CMake package files through the variable they set.
 */

const PC = ".pc";
const PC_PREFIX = `\${pcfiledir}/../..`;
/**
 * The directories of a prefix where CMake's `find_package` looks for a package file: a
 * directory in `lib/cmake/` or `share/cmake/`, and the `cmake` or `CMake` directory of a
 * directory in `lib/` or `share/`, where ECM installs its package (`share/ECM/cmake/`).
 */
const CMAKE_PACKAGE_DIR = /^(?:lib|share)\/(?:cmake\/|[^/]+\/(?:cmake|CMake)\/)/u;
const CMAKE = ".cmake";
/** The variable a file of exported targets sets to the prefix it was found under. */
const CMAKE_PREFIX = "_IMPORT_PREFIX";
/**
 * A line of code, not a comment, that sets that variable or uses it. CMake writes the targets of
 * each configuration in a file of their own (`<name>Targets-release.cmake`), which uses the
 * variable and does not set it: the file that includes it does.
 */
const USES_CMAKE_PREFIX =
  /^[^#\n]*(?:\b(?:set|get_filename_component)\s*\(\s*_IMPORT_PREFIX\s|\$\{_IMPORT_PREFIX\})/mu;
/**
 * The variable `configure_package_config_file` sets, at the start of the file, to the prefix the
 * file was found under. CMake 3.30 and later keep it across the `find_package` calls the file
 * makes.
 */
const PACKAGE_PREFIX = "PACKAGE_PREFIX_DIR";
const PACKAGE_INIT = `get_filename_component(${PACKAGE_PREFIX} `;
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
 * Text with every other name of the prefix replaced by `prefix` itself. On Windows CMake builds
 * are given the prefix by its long name, which holds a space, and write it into their pkg-config
 * files; pkg-config splits the flags it prints at spaces, so a later autotools or Meson build of
 * the same layer would be given `-IC:/Program` and `Files/...`.
 */
export const respellPc = (text: string, prefix: string): string => {
  let done = text;
  for (const name of namesOf(prefix).filter((other) => other !== prefix)) {
    for (const spelling of driveSpellings(name)) {
      done = done.replaceAll(spelling, prefix);
    }
  }
  return done;
};

/** The pkg-config files under `dir`, as paths relative to it with forward slashes. */
const pcFilesIn = async (dir: string): Promise<string[]> => {
  const found = await Array.fromAsync(new Glob(`{lib,share}/pkgconfig/*${PC}`).scan({ cwd: dir }));
  return found.map((path) => path.replaceAll("\\", "/"));
};

/**
 * Rewrites the pkg-config files installed in `dir`, the prefix's directory, to name the prefix
 * only as `prefix`, as `respellPc` does to one file's text.
 */
export const respellPcFiles = async (dir: string, prefix: string): Promise<void> => {
  const paths = await pcFilesIn(dir);
  await mapInBatches(paths, availableParallelism(), async (path) => {
    const target = file(join(dir, path));
    const text = await target.text();
    const respelled = respellPc(text, prefix);
    if (respelled !== text) {
      await target.write(respelled);
    }
  });
};

/**
 * The variable that holds the prefix a CMake package file was found under, or an empty string
 * when the file has none. A file that only mentions a variable, in a comment, does not have it:
 * a path written with it would lead nowhere, and the relocation check would not see it.
 */
const prefixVariableOf = (text: string): string => {
  if (USES_CMAKE_PREFIX.test(text)) {
    return CMAKE_PREFIX;
  }
  if (text.includes(PACKAGE_INIT)) {
    return PACKAGE_PREFIX;
  }
  return "";
};

/**
 * A CMake package file with every spelling of the prefix replaced by the variable that holds
 * the prefix it was found under: `${_IMPORT_PREFIX}` in a file of exported targets, and
 * `${PACKAGE_PREFIX_DIR}` in one `configure_package_config_file` wrote. A package that found a
 * dependency through pkg-config writes the dependency's absolute path into its targets, as
 * FreeType does for Brotli, and ECM writes its install prefix into `ECM_PREFIX`. A file that
 * has neither variable is left as it is, for the relocation check to report.
 */
export const relocateCmake = (text: string, prefix: string): string => {
  const variable = prefixVariableOf(text);
  if (variable === "") {
    return text;
  }
  let done = text;
  for (const spelling of spellingsOf(prefix)) {
    done = done.replaceAll(spelling, `\${${variable}}`);
  }
  return done;
};

const isCmakePackage = (path: string): boolean =>
  path.endsWith(CMAKE) && CMAKE_PACKAGE_DIR.test(path);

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
