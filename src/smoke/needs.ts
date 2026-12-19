// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, type Variant } from "../platform";
import { basename, join } from "node:path/posix";
import { RefusalError } from "../lib";
import { file } from "bun";
import { neededLibraries } from "../checks/needs";
import { readdir } from "node:fs/promises";

/**
 * Which shared libraries the smoke program may need: every needed library must be the system's,
 * by where it is, and none may come from the layers, which ship static libraries alone. A list of
 * the system's frameworks and DLLs would change with each Qt, FFmpeg or KDE release that uses one
 * more, with nothing decided.
 */

const NONE = 0;
/** The directories of macOS's own libraries and frameworks, by install name. */
const MACOS_SYSTEM = ["/System/Library/", "/usr/lib/"];
/** Windows' API sets, which the loader maps to system DLLs, and which no file is named after. */
const API_SET = /^(?:api|ext)-ms-/iu;
const SHARED_LIBRARY = /\.(?:dll|dylib|so(?:\.\d+)*)$/iu;
const SYSTEM32 = "C:/Windows/System32";

/** Where the libraries a program needs may come from. */
export interface NeedsPlaces {
  /** The needed DLLs that are files of Windows' System32 directory. */
  readonly system32: Readonly<Set<string>>;
  /** The names of the shared libraries in the layers, in lower case. */
  readonly layerLibraries: Readonly<Set<string>>;
}

/**
 * The needed libraries of a program that are not the system's, each with the reason: on macOS
 * a library outside `/System/Library/` and `/usr/lib/`, on Windows a DLL that is neither an API
 * set nor in System32, and on both a library the layers hold.
 */
export const foreignNeeds = (
  found: readonly string[],
  os: Os,
  places: Readonly<NeedsPlaces>,
): string[] =>
  found.flatMap((name) => {
    if (places.layerLibraries.has(basename(name).toLowerCase())) {
      return [`${name} (from the layers)`];
    }
    if (os === "macos" && !MACOS_SYSTEM.some((dir) => name.startsWith(dir))) {
      return [`${name} (not under /System/Library or /usr/lib)`];
    }
    if (os === "windows" && !API_SET.test(name) && !places.system32.has(name)) {
      return [`${name} (not in System32)`];
    }
    return [];
  });

/** The names of the shared libraries anywhere under `dir`, in lower case. */
const sharedLibrariesIn = async (dir: string): Promise<Set<string>> => {
  const paths = await readdir(dir, { recursive: true });
  return new Set(
    paths
      .map((path) => basename(path.replaceAll("\\", "/")).toLowerCase())
      .filter((name) => SHARED_LIBRARY.test(name)),
  );
};

/** Whether each name is a file of System32; Windows' file names ignore case. */
const system32Files = async (names: readonly string[]): Promise<Set<string>> => {
  const present = await Promise.all(
    names.map(async (name) => {
      const exists = await file(join(SYSTEM32, name)).exists();
      return { exists, name };
    }),
  );
  type Present = Readonly<{ exists: boolean; name: string }>;
  return new Set(
    present.filter((entry: Present) => entry.exists).map((entry: Present) => entry.name),
  );
};

/**
 * Refuses a program that needs a shared library that is not the system's. `dir` is the directory
 * the layers are unpacked in.
 */
export const checkNeeds = async (
  binary: Readonly<{ program: string; readobj: string; variant: Variant }>,
  dir: string,
): Promise<void> => {
  const { program, readobj, variant } = binary;
  const found = await neededLibraries(program, readobj);
  const { os } = PLATFORMS[variant.platform];
  const foreign = foreignNeeds(found, os, {
    layerLibraries: await sharedLibrariesIn(dir),
    system32: await system32Files(found),
  });
  if (foreign.length > NONE) {
    throw new RefusalError(
      `the smoke program needs libraries not the system's: ${foreign.join(", ")}`,
    );
  }
};
