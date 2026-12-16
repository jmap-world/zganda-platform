// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { Buffer } from "node:buffer";
import { RefusalError } from "../lib";
import { join } from "node:path/posix";
import { open } from "node:fs/promises";

/**
 * The check of the C runtime that the objects of a Windows library ask for. Every library of a
 * variant is built with the static release runtime (`/MT`); a project that chooses its runtime
 * itself, such as Chromium's code in QtPdf, can give objects that no program of the variant can
 * link.
 *
 * The compiler writes the runtime into each object as linker directives, which `dumpbin
 * /directives` prints: `/DEFAULTLIB:` names the C runtime's library in every object, C and C++,
 * and the C++ headers add `/FAILIFMISMATCH:"RuntimeLibrary=…"`. Both are read, and each library
 * named is taken as the runtime it belongs to.
 */

const NONE = 0;

/**
 * A directive of an MSVC object that names its C runtime: the runtime the C++ headers ask the
 * linker to check, in full, or the C runtime's library that every object names.
 */
const RUNTIME =
  /RuntimeLibrary=(?<name>[A-Za-z_]+)"|\/DEFAULTLIB:"?(?<library>LIBCMTD?|MSVCRTD?)(?:\.lib)?"?(?![\w.])/giu;

/** The runtime each C runtime library belongs to, by its name in upper case. */
const RUNTIME_OF_LIBRARY: Readonly<Record<string, string>> = {
  LIBCMT: "MT_StaticRelease",
  LIBCMTD: "MTd_StaticDebug",
  MSVCRT: "MD_DynamicRelease",
  MSVCRTD: "MDd_DynamicDebug",
};

/** How much of one read is searched again with the next, longer than any directive. */
const OVERLAP = 64;
const CHUNK = 1_048_576;
const START = 0;

/** The runtime one directive names, given the groups its match captured. */
const runtimeOf = (groups: Readonly<Partial<Record<string, string>>>): string => {
  const { library = "", name = "" } = groups;
  if (library === "") {
    return name;
  }
  return RUNTIME_OF_LIBRARY[library.toUpperCase()] ?? library;
};

/** The runtimes the directives in a text name, in order. */
const runtimesIn = (text: string): string[] => {
  const search = new RegExp(RUNTIME.source, RUNTIME.flags);
  const found: string[] = [];
  for (let match = search.exec(text); match; match = search.exec(text)) {
    found.push(runtimeOf(match.groups ?? {}));
  }
  return found;
};

/**
 * The C runtimes the objects of an MSVC library ask for, in the order first found. The library is read a part at a time, since a debug library holds
 * its debug information and can be larger than a string; each part is searched with the end of
 * the one before, so that a directive split between two parts is found.
 */
export const runtimeLibrariesIn = async (path: string): Promise<string[]> => {
  const found = new Set<string>();
  const handle = await open(path);
  const buffer = Buffer.alloc(CHUNK);
  /** Searches what is left of the library, given the end of what was read before. */
  const searchRest = async (carried: string): Promise<void> => {
    const { bytesRead } = await handle.read(buffer, START, CHUNK);
    if (bytesRead === START) {
      return;
    }
    const text = carried + buffer.toString("latin1", START, bytesRead);
    for (const runtime of runtimesIn(text)) {
      found.add(runtime);
    }
    await searchRest(text.slice(-OVERLAP));
  };
  try {
    await searchRest("");
  } finally {
    await handle.close();
  }
  return [...found];
};

/** What every object of the variant asks for: the static, release C runtime (`/MT`). */
const STATIC_RELEASE = "MT_StaticRelease";
const QTPDF_LIBRARY = /^lib\/Qt6Pdf[^/]*\.lib$/u;

interface Named {
  readonly path: string;
  readonly runtimes: readonly string[];
}

const isStaticRelease = ({ runtimes }: Named): boolean =>
  runtimes.length > NONE && runtimes.every((runtime) => runtime === STATIC_RELEASE);

const describe = ({ path, runtimes }: Named): string => {
  if (runtimes.length === NONE) {
    return `${path} (no directive names a C runtime)`;
  }
  return `${path} (${runtimes.join(", ")})`;
};

/**
 * Refuses a QtPdf library, among the files `added` to the prefix, one of whose objects asks for
 * another C runtime than `/MT`, or that names none, and refuses a build that installed none.
 */
export const refuseOtherRuntimes = async (
  prefix: string,
  added: readonly string[],
): Promise<void> => {
  const libraries = added.filter((path) => QTPDF_LIBRARY.test(path));
  if (libraries.length === NONE) {
    throw new RefusalError("qtwebengine installed no QtPdf library to check the C runtime of");
  }
  const named = await Promise.all(
    libraries.map(async (path): Promise<Named> => {
      const runtimes = await runtimeLibrariesIn(join(prefix, path));
      return { path, runtimes };
    }),
  );
  const wrong = named.filter((library) => !isStaticRelease(library));
  if (wrong.length > NONE) {
    const listed = wrong.map((library) => describe(library)).join("; ");
    throw new RefusalError(
      `QtPdf's objects must all use the static release C runtime, ${STATIC_RELEASE}, as the rest of the variant does: ${listed}`,
    );
  }
};
