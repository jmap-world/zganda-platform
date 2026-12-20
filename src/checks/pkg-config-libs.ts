// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Checks that the pkg-config files of an MSVC build name libraries the prefix holds. MSVC's
 * linker, and every build system that drives it, reads `-lfoo` as `foo.lib`; several projects
 * give their static library another name with MSVC while their pkg-config file still says
 * `-lfoo`, and a consumer that links through that file then fails to find the library. Others
 * name a C++ library of GCC or LLVM, `-lstdc++` or `-lc++`, which MSVC does not have.
 */

import { PLATFORMS, type Variant } from "../platform";
import { RefusalError, isNotFound } from "../lib";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { readdir } from "node:fs/promises";

const VARIABLE = /^(?<name>[\w.]+)=(?<value>.*)$/u;
const REFERENCE = /\$\{(?<name>[\w.]+)\}/gu;
const LIBS = /^Libs(?:\.private)?:(?<flags>.*)$/u;
const LIBRARY = /^-l(?<name>.+)$/u;
const ROUNDS = 8;
const NEXT = 1;
const NONE = 0;
const PACKAGE_DIRS: readonly string[] = ["lib/pkgconfig", "share/pkgconfig"];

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

/** The libraries one `Libs:` or `Libs.private:` line names with `-l`, its variables expanded. */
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
 * The libraries the `Libs:` and `Libs.private:` lines of a pkg-config file name that are not
 * among `libraries` as `name.lib`, in any case, as Windows compares file names. Both lines are
 * read: every library of the prefix is static, so a consumer links what `Libs.private:` names
 * too, and pkg-config prints it when asked with `--static`.
 */
export const unfoundLibraries = (pc: string, libraries: readonly string[]): string[] => {
  const lines = pc.split("\n").map((line) => line.trimEnd());
  const variables = variablesOf(lines);
  const held = new Set(libraries.map((name) => name.toLowerCase()));
  return lines
    .flatMap((line) => librariesOf(line, variables))
    .filter((name) => !held.has(`${name}.lib`.toLowerCase()));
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

/**
 * The directories of MSVC's `LIB` variable, which the developer environment sets to the compiler's
 * and the Windows SDK's libraries: where link.exe finds `ws2_32.lib` and the other system
 * libraries a pkg-config file may name.
 */
export const libSearchPath = (value = ""): string[] =>
  value.split(";").filter((dir) => dir.length > NONE);

/** The pkg-config files of the prefix, each with its path below the prefix and its text. */
const packageFilesIn = async (prefix: string): Promise<(readonly [string, string])[]> => {
  const listed = await Promise.all(
    PACKAGE_DIRS.map(async (dir) => {
      const names = await namesIn(join(prefix, dir));
      return names.filter((name) => name.endsWith(".pc")).map((name) => `${dir}/${name}`);
    }),
  );
  return Promise.all(
    listed
      .flat()
      .toSorted()
      .map(async (path) => {
        const text = await file(join(prefix, path)).text();
        return [path, text] as const;
      }),
  );
};

/**
 * Each pkg-config file in the prefix whose `Libs:` or `Libs.private:` names a library that neither
 * the prefix nor one of the system's library directories holds.
 */
export const checkMsvcLibraries = async (
  prefix: string,
  systemDirs: readonly string[] = [],
): Promise<string[]> => {
  const held = await Promise.all(
    [join(prefix, "lib"), ...systemDirs].map(async (dir) => {
      const names = await namesIn(dir);
      return names;
    }),
  );
  const libraries = held.flat();
  const texts = await packageFilesIn(prefix);
  return texts.flatMap(([path, text]) =>
    unfoundLibraries(text, libraries).map(
      (library) =>
        `${path} names -l${library}, but neither the prefix's lib/ nor LIB holds ${library}.lib`,
    ),
  );
};

/**
 * Refuses a layer built for Windows whose prefix holds a pkg-config file that names a library
 * neither the prefix, the layers below included, nor the directories of `LIB` hold. Other
 * systems, and layers of every platform, pass: their linkers find `-lfoo` as `libfoo.a`, which
 * every project installs.
 */
export const refuseUnfoundLibraries = async (
  layer: string,
  prefix: string,
  variant?: Variant,
): Promise<void> => {
  if (!variant || PLATFORMS[variant.platform].os !== "windows") {
    return;
  }
  const unfound = await checkMsvcLibraries(prefix, libSearchPath(process.env["LIB"]));
  if (unfound.length > NONE) {
    throw new RefusalError(
      `the ${layer} layer's pkg-config files name libraries MSVC cannot find:\n${unfound.join("\n")}`,
    );
  }
};
