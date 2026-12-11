// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Checks that the pkg-config files of an MSVC build name libraries the prefix holds. MSVC's
 * linker, and every build system that drives it, reads `-lfoo` as `foo.lib`; several projects
 * give their static library another name with MSVC while their pkg-config file still says
 * `-lfoo`, and a consumer that links through that file then fails to find the library.
 */

import { PLATFORMS, type Variant } from "../platform";
import { RefusalError, isNotFound } from "../lib";
import { file } from "bun";
import { join } from "node:path/posix";
import { readdir } from "node:fs/promises";

const VARIABLE = /^(?<name>[\w.]+)=(?<value>.*)$/u;
const REFERENCE = /\$\{(?<name>[\w.]+)\}/gu;
const LIBS = /^Libs:(?<flags>.*)$/u;
const LIBRARY = /^-l(?<name>.+)$/u;
const ROUNDS = 8;
const NEXT = 1;
const PACKAGE_FILES = "lib/pkgconfig";

/** The file's variables, as `name=value` lines define them. */
const variablesOf = (lines: readonly string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(
    lines.flatMap((line) => {
      const match = VARIABLE.exec(line);
      if (!match) {
        return [];
      }
      const { name = "", value = "" } = match.groups ?? {};
      return [[name, value] as const];
    }),
  );

/** A value with its variable references replaced, as far as a few rounds of nesting go. */
const expanded = (
  value: string,
  variables: Readonly<Record<string, string>>,
  rounds: number = ROUNDS,
): string => {
  const next = value.replaceAll(
    REFERENCE,
    (whole: string, name: string) => variables[name] ?? whole,
  );
  if (next === value || rounds <= NEXT) {
    return next;
  }
  return expanded(next, variables, rounds - NEXT);
};

/** The libraries one `Libs:` line names with `-l`, its variables expanded. */
const librariesOf = (line: string, variables: Readonly<Record<string, string>>): string[] => {
  const match = LIBS.exec(line);
  if (!match) {
    return [];
  }
  const { flags = "" } = match.groups ?? {};
  return expanded(flags, variables)
    .split(" ")
    .flatMap((flag) => {
      const library = LIBRARY.exec(flag);
      if (!library) {
        return [];
      }
      const { name = "" } = library.groups ?? {};
      return [name];
    });
};

/**
 * The libraries the `Libs:` line of a pkg-config file names that are not among `libraries` as
 * `name.lib`. `Libs.private` is not read: it may name the system's own libraries.
 */
export const unfoundLibraries = (pc: string, libraries: readonly string[]): string[] => {
  const lines = pc.split("\n").map((line) => line.trimEnd());
  const variables = variablesOf(lines);
  return lines
    .flatMap((line) => librariesOf(line, variables))
    .filter((name) => !libraries.includes(`${name}.lib`));
};

/** The names in a directory; none when the layer did not make it. */
const namesIn = async (path: string): Promise<string[]> => {
  try {
    return await readdir(path);
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
};

/** Each pkg-config file in the prefix whose `Libs:` names a library the prefix does not hold. */
export const checkMsvcLibraries = async (prefix: string): Promise<string[]> => {
  const libraries = await namesIn(join(prefix, "lib"));
  const listed = await namesIn(join(prefix, PACKAGE_FILES));
  const files = listed.filter((name) => name.endsWith(".pc")).toSorted();
  const texts = await Promise.all(
    files.map(async (name) => {
      const text = await file(join(prefix, PACKAGE_FILES, name)).text();
      return [name, text] as const;
    }),
  );
  return texts.flatMap(([name, text]) =>
    unfoundLibraries(text, libraries).map(
      (library) =>
        `${PACKAGE_FILES}/${name} names -l${library}, but the prefix has no lib/${library}.lib`,
    ),
  );
};

const NONE = 0;

/**
 * Refuses a layer built for Windows whose prefix holds a pkg-config file that names a library the
 * prefix does not hold, the layers below included. Other systems, and layers of every platform,
 * pass: their linkers find `-lfoo` as `libfoo.a`, which every project installs.
 */
export const refuseUnfoundLibraries = async (
  layer: string,
  prefix: string,
  variant?: Variant,
): Promise<void> => {
  if (!variant || PLATFORMS[variant.platform].os !== "windows") {
    return;
  }
  const unfound = await checkMsvcLibraries(prefix);
  if (unfound.length > NONE) {
    throw new RefusalError(
      `the ${layer} layer's pkg-config files name libraries MSVC cannot find:\n${unfound.join("\n")}`,
    );
  }
};
