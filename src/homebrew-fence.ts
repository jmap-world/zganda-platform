// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { URL, fileURLToPath } from "node:url";
import type { Os } from "./platform";
import { RefusalError } from "./lib";

/**
 * What keeps the libraries of a macOS build machine's package managers, Homebrew's above all, out
 * of the builds. The macOS runners carry Homebrew on PATH, and a build that finds a library there
 * links one that no consumer has. On Linux and Windows nothing is fenced: Linux builds take their
 * system libraries from the pinned container on purpose, and Windows has no such prefixes.
 *
 * - CMake loads `cmake/homebrew-fence.cmake` before the project, which ignores the prefixes.
 * - Meson's CMake dependency lookups load the same script, through `cmake/homebrew-fence.ini`.
 * - pkg-config reads the layers' directories alone: `PKG_CONFIG_LIBDIR` replaces its defaults.
 * - CMake is given the Python to run, mise's, by path: FindPython looks for Python frameworks in
 *   places the ignored prefixes do not cover, and would find Homebrew's.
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
