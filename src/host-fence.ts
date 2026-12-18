// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, type PlatformId, hostPlatform } from "./platform";
import { URL, fileURLToPath } from "node:url";
import { env, which } from "bun";
import { RefusalError } from "./lib";
import { buildPathsOf } from "./build-paths";
import { dirname } from "node:path/posix";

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
 * On Windows the runner image holds dozens of toolchains and libraries, Strawberry Perl's MinGW,
 * the MinGW in C:\mingw64, Git's MinGW and MSYS tools, a Win64 OpenSSL, vcpkg, LLVM, Chocolatey's
 * packages and the hosted Python, Ruby and Go among them, so the fence keeps what may stay rather
 * than naming what must go:
 *
 * - Every build step runs with a PATH that holds only the directories below Windows' own, the
 *   MSVC installation and the Windows SDK that vcvarsall.bat sets up, mise's tools and the pinned
 *   tools' root. A step that runs a program of the build machine keeps that program's directory:
 *   `git apply` keeps git's, and the smoke program's build keeps cargo's. The configure scripts
 *   run in the pinned MSYS2's shell, named by path, which puts MSYS2's own tools on PATH.
 * - CMake, the smoke program's probe included, loads `cmake/windows-fence.cmake`, which ignores
 *   the image's library-carrying prefixes and the directories find modules name by path.
 * - Meson's CMake dependency lookups load the same script, through `cmake/windows-fence.ini`.
 * - CMake is given the Python to run, mise's, by path, so that FindPython does not take another,
 *   such as one the registry names.
 *
 * Linux builds are not fenced: they take their system libraries from the pinned container on
 * purpose.
 *
 * Not fenced anywhere: a project's own test of a path with `if(EXISTS)` or a glob, and the layer
 * hooks' commands, which name their programs by path.
 */

const FENCE_SCRIPT = fileURLToPath(new URL("../cmake/homebrew-fence.cmake", import.meta.url));
const MESON_FILE = fileURLToPath(new URL("../cmake/homebrew-fence.ini", import.meta.url));
const WINDOWS_SCRIPT = fileURLToPath(new URL("../cmake/windows-fence.cmake", import.meta.url));
const WINDOWS_MESON_FILE = fileURLToPath(new URL("../cmake/windows-fence.ini", import.meta.url));

/** The options of a CMake configure on `os` that load the fence. */
export const cmakeFence = (os: Os): string[] => {
  if (os === "macos") {
    return ["-C", FENCE_SCRIPT];
  }
  if (os === "windows") {
    return ["-C", WINDOWS_SCRIPT];
  }
  return [];
};

/** The options of a CMake configure on `os` that name the Python the build runs. */
export const cmakePython = (os: Os, python: string | undefined, what: string): string[] => {
  if (os === "linux") {
    return [];
  }
  if (typeof python !== "string") {
    throw new RefusalError(`${what} is built on ${os} without the path of mise's Python`);
  }
  return [`-DPython3_EXECUTABLE=${python}`, `-DPython_EXECUTABLE=${python}`];
};

/** The options of a Meson setup on `os` that fence its CMake dependency lookups. */
export const mesonFence = (os: Os): string[] => {
  if (os === "macos") {
    return ["--native-file", MESON_FILE];
  }
  if (os === "windows") {
    return ["--native-file", WINDOWS_MESON_FILE];
  }
  return [];
};

/** The variables that make pkg-config on `os` read `searchPath` and nothing else. */
export const pkgConfigFence = (os: Os, searchPath: string): Record<string, string> => {
  if (os !== "macos") {
    return {};
  }
  return { PKG_CONFIG_LIBDIR: searchPath };
};

/**
 * The directories, with every one below, that a macOS build step drops from PATH: Homebrew's, and
 * those of /usr/local. A deny list suffices on macOS: what is left is the system's own.
 */
const MACOS_FENCED = ["/opt/homebrew", "/usr/local"];

/**
 * The variables that name the directories, with every one below, that a Windows build step keeps
 * on PATH: Windows itself, the MSVC installation and the Windows SDK vcvarsall.bat set up, and
 * mise's tools. Everything else the runner image puts on PATH is dropped, since it holds dozens
 * of toolchains and libraries, and an allow list does not go stale as the image changes.
 */
const WINDOWS_KEPT = ["SystemRoot", "VSINSTALLDIR", "WindowsSdkDir", "MISE_DATA_DIR"];

/** The separator of the directories of PATH on each system. */
const PATH_SEPARATORS: Readonly<Record<Os, string>> = { linux: ":", macos: ":", windows: ";" };
const TRAILING_SLASHES = /\/+$/u;

/** A directory as the fence compares it: forward slashes, and on Windows in one case. */
const comparable = (os: Os, directory: string): string => {
  const slashed = directory.replaceAll("\\", "/").replace(TRAILING_SLASHES, "");
  if (os === "windows") {
    return slashed.toLowerCase();
  }
  return slashed;
};

/** Whether `directory` is one of `roots`, or below one. */
const isBelow = (os: Os, directory: string, roots: readonly string[]): boolean => {
  const compared = comparable(os, directory);
  return roots
    .map((root) => comparable(os, root))
    .some((root) => root !== "" && (compared === root || compared.startsWith(`${root}/`)));
};

/** The name a variable has among `names`: on Windows, where names are in no one case, in any case. */
const nameIn = (os: Os, wanted: string, names: readonly string[]): string | undefined =>
  names.find(
    (name) => name === wanted || (os === "windows" && name.toUpperCase() === wanted.toUpperCase()),
  );

const valueOf = (
  os: Os,
  variables: Readonly<Record<string, string | undefined>>,
  wanted: string,
): string => variables[nameIn(os, wanted, Object.keys(variables)) ?? wanted] ?? "";

/**
 * The roots a Windows build step keeps on PATH. mise's directory is the one its action names, or
 * else mise's default under LOCALAPPDATA.
 */
const windowsKept = (os: Os, inherited: Readonly<Record<string, string | undefined>>): string[] => {
  if (os !== "windows") {
    return [];
  }
  const roots = WINDOWS_KEPT.map((name) => valueOf("windows", inherited, name));
  if (valueOf("windows", inherited, "MISE_DATA_DIR") === "") {
    const local = valueOf("windows", inherited, "LOCALAPPDATA");
    if (local !== "") {
      roots.push(`${local}/mise`);
    }
  }
  return roots;
};

/**
 * Whether a build step on `os` keeps `directory` on PATH: on macOS when it is not Homebrew's, on
 * Windows when it is at or below one of `roots`.
 */
const keeps = (os: Os, directory: string, roots: readonly string[]): boolean => {
  if (os === "windows") {
    return isBelow(os, directory, roots);
  }
  return !isBelow(os, directory, MACOS_FENCED);
};

/** What the fence reads of the build machine. */
export interface FenceMachine {
  /** The variables the build runs with. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Directories that stay on a Windows PATH, with every one below. */
  readonly kept?: readonly string[];
}

/**
 * The variables a build step on `os` runs with: its own, and its PATH fenced. The PATH is the
 * step's own, or else that of the variables the build runs with, and keeps the name it has there.
 * On macOS it loses every directory at or below /opt/homebrew and /usr/local. On Windows it keeps
 * only Windows', MSVC's, the Windows SDK's and mise's directories, and those `kept` names, such as
 * the tools' root or the directory of a program the step runs. On Linux it is left as it is.
 */
export const fencedEnv = (
  os: Os,
  stepEnv: Readonly<Record<string, string>>,
  machine: Readonly<FenceMachine>,
): Readonly<Record<string, string>> => {
  const { env: inherited, kept = [] } = machine;
  if (os === "linux") {
    return stepEnv;
  }
  const name =
    nameIn(os, "PATH", Object.keys(stepEnv)) ??
    nameIn(os, "PATH", Object.keys(inherited)) ??
    "PATH";
  const separator = PATH_SEPARATORS[os];
  const path = stepEnv[name] ?? inherited[name] ?? "";
  const roots = [...kept, ...windowsKept(os, inherited)];
  const fenced = path.split(separator).filter((directory) => keeps(os, directory, roots));
  return Object.fromEntries([...Object.entries(stepEnv), [name, fenced.join(separator)]]);
};

/**
 * The variables a build step on `platform` runs with, fenced as `fencedEnv` says, given the
 * variables the build runs with and how PATH is searched. On Windows the tools' root stays on
 * PATH, and so does the directory of each of `programs`, as `find` finds it before the fence: the
 * programs the step runs from the build machine, such as git. On macOS neither is needed, and a
 * Homebrew directory stays fenced even when a program is found there.
 */
export const stepEnvWith =
  (
    platform: PlatformId,
    inherited: Readonly<Record<string, string | undefined>>,
    find: (program: string) => string | null | undefined,
  ) =>
  (
    stepEnv: Readonly<Record<string, string>>,
    programs: readonly string[] = [],
  ): Readonly<Record<string, string>> => {
    const found = programs.flatMap((program) => {
      const path = find(program);
      if (typeof path !== "string") {
        return [];
      }
      return [dirname(path.replaceAll("\\", "/"))];
    });
    return fencedEnv(PLATFORMS[platform].os, stepEnv, {
      env: inherited,
      kept: [buildPathsOf(platform).tools, ...found],
    });
  };

/** The variables a build step on this machine runs with, as `stepEnvWith` says. */
export const hostStepEnv = (
  stepEnv: Readonly<Record<string, string>>,
  programs: readonly string[] = [],
): Readonly<Record<string, string>> =>
  stepEnvWith(hostPlatform(), env, (program) => which(program))(stepEnv, programs);
