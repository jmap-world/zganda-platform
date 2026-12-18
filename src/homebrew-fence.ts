// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, hostPlatform } from "./platform";
import { URL, fileURLToPath } from "node:url";
import { RefusalError } from "./lib";
import { env } from "bun";

/**
 * What keeps the libraries and programs of a macOS build machine's package managers out of the
 * builds: Homebrew's, in /opt/homebrew, and what is in /usr/local. The macOS runners carry
 * Homebrew on PATH, and a build that finds a library there links one that no consumer has, while
 * one that runs a program from there depends on what the runner image happens to hold. On Linux
 * and Windows nothing is fenced: Linux builds take their system libraries from the pinned
 * container on purpose, and on Windows the runner's own prefixes, such as Strawberry Perl's
 * `C:\Strawberry\c`, are left as they are.
 *
 * - Every build step runs with /opt/homebrew/bin, /opt/homebrew/sbin, /usr/local/bin and
 *   /usr/local/sbin taken off PATH, so CMake, Meson, configure scripts and make find no program
 *   there, and CMake does not take their parents as prefixes.
 * - CMake loads `cmake/homebrew-fence.cmake` before the project, which ignores both prefixes and
 *   the directories under them that find modules name by path.
 * - Meson's CMake dependency lookups load the same script, through `cmake/homebrew-fence.ini`.
 * - pkg-config reads the layers' directories alone: `PKG_CONFIG_LIBDIR` replaces its defaults.
 * - CMake is given the Python to run, mise's, by path: FindPython looks for Python frameworks in
 *   directories that neither the ignored prefixes nor the ignored directories cover, and would
 *   find Homebrew's.
 *
 * Not fenced: other directories under the two prefixes that are on PATH, such as the
 * `/opt/homebrew/opt/<formula>/bin` of a formula the runner image puts there, whose programs stay
 * found and whose parents CMake still takes as prefixes; a project's own test of a path with
 * `if(EXISTS)` or a glob; and the commands the driver runs itself outside the build steps, such as
 * `git apply` on a source.
 */

const FENCE_SCRIPT = fileURLToPath(new URL("../cmake/homebrew-fence.cmake", import.meta.url));
const MESON_FILE = fileURLToPath(new URL("../cmake/homebrew-fence.ini", import.meta.url));

/** The options of a CMake configure on `os` that load the fence. */
export const cmakeFence = (os: Os): string[] => {
  if (os !== "macos") {
    return [];
  }
  return ["-C", FENCE_SCRIPT];
};

/** The options of a CMake configure on `os` that name the Python the build runs. */
export const cmakePython = (os: Os, python: string | undefined, what: string): string[] => {
  if (os !== "macos") {
    return [];
  }
  if (typeof python !== "string") {
    throw new RefusalError(`${what} is built on macOS without the path of mise's Python`);
  }
  return [`-DPython3_EXECUTABLE=${python}`, `-DPython_EXECUTABLE=${python}`];
};

/** The options of a Meson setup on `os` that fence its CMake dependency lookups. */
export const mesonFence = (os: Os): string[] => {
  if (os !== "macos") {
    return [];
  }
  return ["--native-file", MESON_FILE];
};

/** The variables that make pkg-config on `os` read `searchPath` and nothing else. */
export const pkgConfigFence = (os: Os, searchPath: string): Record<string, string> => {
  if (os !== "macos") {
    return {};
  }
  return { PKG_CONFIG_LIBDIR: searchPath };
};

/** The program directories that a macOS build step does not search. */
export const PROGRAM_DIRECTORIES: ReadonlySet<string> = new Set([
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
]);

const TRAILING_SLASHES = /\/+$/u;

/**
 * The variables a build step on `os` runs with: its own, and on macOS a PATH without the program
 * directories, made from the step's own PATH, or else from `inherited`, the PATH of the build.
 */
export const fencedEnv = (
  os: Os,
  stepEnv: Readonly<Record<string, string>>,
  inherited: string,
): Readonly<Record<string, string>> => {
  if (os !== "macos") {
    return stepEnv;
  }
  const { PATH: path = inherited } = stepEnv;
  const kept = path
    .split(":")
    .filter((directory) => !PROGRAM_DIRECTORIES.has(directory.replace(TRAILING_SLASHES, "")));
  return Object.fromEntries([...Object.entries(stepEnv), ["PATH", kept.join(":")]]);
};

/** The variables a build step on this machine runs with, fenced as `fencedEnv` says. */
export const hostStepEnv = (
  stepEnv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> => {
  const { PATH: inherited = "" } = env;
  return fencedEnv(PLATFORMS[hostPlatform()].os, stepEnv, inherited);
};
