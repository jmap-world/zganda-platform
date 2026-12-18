// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, hostPlatform } from "./platform";
import { URL, fileURLToPath } from "node:url";
import { RefusalError } from "./lib";
import { env } from "bun";

/**
 * What keeps the libraries and programs a build machine's own package managers installed out of
 * the builds, which must find only the layers below and the tools the repository pins. A build
 * that finds a library there links one that no consumer has; one that runs a program from there
 * depends on what the runner image happens to hold.
 *
 * On macOS the fence is around /opt/homebrew, Homebrew's, and /usr/local, where Homebrew on Intel
 * and hand installs go:
 *
 * - Every build step, the steps that install the host tools and `git apply` on a source included,
 *   runs with no directory at or below either prefix on PATH, so CMake, Meson, configure scripts
 *   and make find no program there, and CMake takes none of them as a prefix.
 * - CMake loads `cmake/homebrew-fence.cmake` before the project, which ignores both prefixes and
 *   the directories under them that find modules name by path.
 * - Meson's CMake dependency lookups load the same script, through `cmake/homebrew-fence.ini`.
 * - pkg-config reads the layers' directories alone: `PKG_CONFIG_LIBDIR` replaces its defaults.
 * - CMake is given the Python to run, mise's, by path: FindPython looks for Python frameworks in
 *   directories that neither the ignored prefixes nor the ignored directories cover, and would
 *   find Homebrew's.
 *
 * The smoke program is fenced the same way: its CMake probe loads the script, and its build runs
 * with the fenced PATH, so that a layer's package that leans on the build machine fails there.
 *
 * On Windows the fence is around C:\Strawberry, the runner's Strawberry Perl, which carries a
 * MinGW toolchain, its libraries, `gmake` and a `pkg-config.bat`: every build step runs with no
 * directory below it on PATH, and CMake, the smoke program's probe included, loads
 * `cmake/strawberry-fence.cmake`, which ignores its prefixes and the directories FindPerl names
 * by path. No Windows build runs Perl from CMake; the configure scripts run the pinned MSYS2
 * Perl. The runner's other directories on PATH, such as Git's, MinGW's in C:\mingw64, OpenSSL's
 * and Chocolatey's, are not fenced.
 *
 * Linux builds are not fenced: they take their system libraries from the pinned container on
 * purpose.
 *
 * Not fenced anywhere: a project's own test of a path with `if(EXISTS)` or a glob, and the layer
 * hooks' commands, which name their programs by path.
 */

const FENCE_SCRIPT = fileURLToPath(new URL("../cmake/homebrew-fence.cmake", import.meta.url));
const STRAWBERRY_SCRIPT = fileURLToPath(
  new URL("../cmake/strawberry-fence.cmake", import.meta.url),
);
const MESON_FILE = fileURLToPath(new URL("../cmake/homebrew-fence.ini", import.meta.url));

/** The options of a CMake configure on `os` that load the fence. */
export const cmakeFence = (os: Os): string[] => {
  if (os === "macos") {
    return ["-C", FENCE_SCRIPT];
  }
  if (os === "windows") {
    return ["-C", STRAWBERRY_SCRIPT];
  }
  return [];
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

/** The directories that a build step on each system drops from PATH, with every one below. */
const FENCED_PATHS: Readonly<Record<Os, readonly string[]>> = {
  linux: [],
  macos: ["/opt/homebrew", "/usr/local"],
  windows: ["c:/strawberry"],
};

/** The separator of the directories of PATH on each system. */
const PATH_SEPARATORS: Readonly<Record<Os, string>> = { linux: ":", macos: ":", windows: ";" };
const NONE = 0;
const TRAILING_SLASHES = /\/+$/u;

/** A directory as the fence compares it: forward slashes, and on Windows in one case. */
const comparable = (os: Os, directory: string): string => {
  const slashed = directory.replaceAll("\\", "/").replace(TRAILING_SLASHES, "");
  if (os === "windows") {
    return slashed.toLowerCase();
  }
  return slashed;
};

const isFenced = (os: Os, directory: string): boolean => {
  const compared = comparable(os, directory);
  return FENCED_PATHS[os].some((root) => compared === root || compared.startsWith(`${root}/`));
};

/** The name PATH has among `names`: on Windows, where names are in no one case, in any case. */
const pathNameIn = (os: Os, names: readonly string[]): string | undefined =>
  names.find((name) => name === "PATH" || (os === "windows" && name.toUpperCase() === "PATH"));

/**
 * The variables a build step on `os` runs with: its own, and a PATH without the fenced
 * directories, made from the step's own PATH, or else from that of `inherited`, the variables the
 * build runs with, and given the name it has there.
 */
export const fencedEnv = (
  os: Os,
  stepEnv: Readonly<Record<string, string>>,
  inherited: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> => {
  if (FENCED_PATHS[os].length === NONE) {
    return stepEnv;
  }
  const name =
    pathNameIn(os, Object.keys(stepEnv)) ?? pathNameIn(os, Object.keys(inherited)) ?? "PATH";
  const separator = PATH_SEPARATORS[os];
  const path = stepEnv[name] ?? inherited[name] ?? "";
  const kept = path.split(separator).filter((directory) => !isFenced(os, directory));
  return Object.fromEntries([...Object.entries(stepEnv), [name, kept.join(separator)]]);
};

/** The variables a build step on this machine runs with, fenced as `fencedEnv` says. */
export const hostStepEnv = (
  stepEnv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> => fencedEnv(PLATFORMS[hostPlatform()].os, stepEnv, env);
