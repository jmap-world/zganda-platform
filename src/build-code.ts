// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run, sha256File } from "./lib";
import { isTable, readTable } from "./toml-table";
import { Glob } from "bun";
import type { Os } from "./platform";
import { join } from "node:path/posix";
import { runtimePackages } from "./runtime-packages";

/**
 * The files whose content decides the bytes a layer's build produces: every file git tracks under
 * `src/` but those that publish, describe, plan, prepare or check the builds without changing
 * them, and those that compute the identities, and the CMake scripts under `cmake/` that builds
 * include. An entry that starts with `!` takes files out. A change to
 * how identities are computed changes them by itself where it changes their inputs; where it must
 * rebuild without that, it raises `IDENTITY_SCHEME`.
 */
export const BUILD_CODE: readonly string[] = [
  "src/**",
  "cmake/**",
  "!src/sbom/**",
  "!src/smoke/**",
  "!src/oci.ts",
  "!src/oci-index.ts",
  "!src/oci-names.ts",
  "!src/oci-push.ts",
  "!src/oci-verify.ts",
  "!src/publish.ts",
  "!src/publish/**",
  "!src/compare.ts",
  "!src/plan.ts",
  "!src/plan-platform.ts",
  "!src/job.ts",
  "!src/pin-sums.ts",
  "!src/build-tools-pin.ts",
  "!src/checks/hardening.ts",
  "!src/checks/needs.ts",
  "!src/checks/llvm.ts",
  "!src/checks/msvc.ts",
  "!src/checks/ffmpeg.ts",
  "!src/checks/relocatable.ts",
  "!src/identity.ts",
  "!src/build-code.ts",
  "!src/layer-environment.ts",
  "!src/probe.ts",
  "!src/apt-probe.ts",
  "!src/build-pin.ts",
  "!src/runtime-packages.ts",
];

/**
 * Build-code files that plainly serve one system: each counts only in that system's layers. A
 * file listed here and changed rebuilds nothing of the other systems, so a file goes in a list
 * only when its name or its whole content is for that system, and every place that calls it does
 * so for that system alone. A file that decides by itself which systems it acts on stays out.
 */
export const OS_ONLY: Readonly<Record<Os, readonly string[]>> = {
  linux: [
    "src/apt-install.ts",
    "src/apt-snapshot.ts",
    "src/checks/fortifiable.ts",
    "src/crt.ts",
    "src/layers/base-openssl.ts",
  ],
  macos: ["cmake/homebrew-fence.cmake", "cmake/homebrew-fence.ini"],
  windows: [
    "cmake/windows-fence.cmake",
    "cmake/windows-fence.ini",
    "src/checks/c-runtime.ts",
    "src/meson-names.ts",
    "src/meson-native.ts",
    "src/msvc-flags.ts",
    "src/recipes/msvc.ts",
  ],
};

/**
 * The tools of mise.toml's `[tools]` that a build runs, each named by its key or by the last part
 * of its key, lowercased (`aqua:Kitware/CMake` is `cmake`). The other tools check the repository
 * and never touch a build, so a new version of one rebuilds nothing.
 */
export const BUILD_TOOLS: readonly string[] = [
  "bun",
  "cmake",
  "ninja",
  "uv",
  "python",
  "pipx:meson",
];

/**
 * What a repository gives every layer's identity: its build code, its build tools and the
 * packages the build code loads.
 */
export interface Repository {
  readonly root: string;
  /** Repository path → sha256, for each file `BUILD_CODE` selects: what an `all` layer counts. */
  readonly code: Readonly<Record<string, string>>;
  /** For each system, the entries of `code` but those `OS_ONLY` gives another system. */
  readonly systems: Readonly<Record<Os, Readonly<Record<string, string>>>>;
  /** Name in `BUILD_TOOLS` → the version mise.toml pins. */
  readonly tools: Readonly<Record<string, string>>;
  /** Lock key → `<version> <integrity>` of each package the build code loads at run time. */
  readonly packages: Readonly<Record<string, string>>;
}

const EXCLUDE = "!";
const NONE = 0;
const ONE = 1;
const LAST = -1;

const matches = (pattern: string, path: string): boolean => new Glob(pattern).match(path);

/**
 * The paths git tracks under `src/` and `cmake/` that `BUILD_CODE` selects, sorted. Only tracked files count:
 * a file left in the worktree by an editor or a test is not part of any build that CI runs.
 */
const codePaths = async (root: string): Promise<string[]> => {
  const listed = await run(["git", "ls-files", "-z", "--", "src", "cmake"], { cwd: root }).catch(
    (error: unknown) => {
      throw new RefusalError(`${root} is not a git checkout: pass the repository's root`, {
        cause: error,
      });
    },
  );
  const included = BUILD_CODE.filter((glob) => !glob.startsWith(EXCLUDE));
  const excluded = BUILD_CODE.filter((glob) => glob.startsWith(EXCLUDE)).map((glob) =>
    glob.slice(EXCLUDE.length),
  );
  return listed
    .split("\0")
    .filter(
      (path) =>
        path !== "" &&
        included.some((glob) => matches(glob, path)) &&
        !excluded.some((glob) => matches(glob, path)),
    )
    .toSorted();
};

/** Repository path → sha256, for each of the paths. */
export const sumsOf = async (
  root: string,
  paths: readonly string[],
): Promise<Record<string, string>> => {
  const sums = await Promise.all(
    paths.map(async (path) => {
      const sum = await sha256File(join(root, path));
      return [path, sum] as const;
    }),
  );
  return Object.fromEntries(sums);
};

/** The last part of a mise tool key, lowercased: `aqua:Kitware/CMake` gives `cmake`. */
const shortName = (key: string): string => (key.split(/[:/]/u).at(LAST) ?? key).toLowerCase();

/** The version mise.toml pins for each tool of `BUILD_TOOLS`. */
const buildToolVersions = async (root: string): Promise<Record<string, string>> => {
  const path = join(root, "mise.toml");
  const { tools = {} } = await readTable(path);
  if (!isTable(tools)) {
    throw new RefusalError(`${path}: \`[tools]\` is not a table`);
  }
  return Object.fromEntries(
    BUILD_TOOLS.map((name) => {
      const keys = Object.keys(tools).filter((key) => key === name || shortName(key) === name);
      const [key = ""] = keys;
      const { [key]: version } = tools;
      if (keys.length !== ONE || typeof version !== "string") {
        throw new RefusalError(
          `${path}: build tool \`${name}\` must be one key of \`[tools]\` with a version string`,
        );
      }
      return [name, version];
    }),
  );
};

/**
 * Refuses a list of one system's files that names a file twice, a file of another system's list,
 * or a file that is not build code git tracks: a name left behind by a rename would otherwise
 * stop matching without a word.
 */
const checkOsOnly = (
  osOnly: Readonly<Record<Os, readonly string[]>>,
  paths: readonly string[],
): void => {
  const listed = Object.values(osOnly).flat();
  const twice = [...new Set(listed.filter((path, index) => listed.indexOf(path) !== index))];
  if (twice.length > NONE) {
    throw new RefusalError(
      `build code can serve one system alone, but is listed more than once: ${twice.join(", ")}`,
    );
  }
  const known = new Set(paths);
  const unknown = listed.filter((path) => !known.has(path));
  if (unknown.length > NONE) {
    throw new RefusalError(
      `listed as one system's build code, but not build code that git tracks: ${unknown.join(", ")}`,
    );
  }
};

/** The build code each system counts: every file but those listed for another system. */
const codeOfSystems = (
  code: Readonly<Record<string, string>>,
  osOnly: Readonly<Record<Os, readonly string[]>>,
): Record<Os, Record<string, string>> => {
  const forSystem = (os: Os): Record<string, string> => {
    const others = new Set(
      Object.entries(osOnly)
        .filter(([other]: readonly [string, readonly string[]]) => other !== os)
        .flatMap(([, paths]: readonly [string, readonly string[]]) => paths),
    );
    return Object.fromEntries(
      Object.entries(code).filter(([path]: readonly [string, string]) => !others.has(path)),
    );
  };
  return { linux: forSystem("linux"), macos: forSystem("macos"), windows: forSystem("windows") };
};

/**
 * The build code, build tools and run-time packages of the repository at `root`, with the build
 * code split by system as `osOnly` lists it.
 */
export const readRepository = async (
  root: string,
  osOnly: Readonly<Record<Os, readonly string[]>> = OS_ONLY,
): Promise<Repository> => {
  const paths = await codePaths(root);
  if (paths.length === NONE) {
    throw new RefusalError(
      `git tracks no build code under ${root}/src: pass the repository's root`,
    );
  }
  checkOsOnly(osOnly, paths);
  const [code, tools, packages] = await Promise.all([
    sumsOf(root, paths),
    buildToolVersions(root),
    runtimePackages(root),
  ]);
  return { code, packages, root, systems: codeOfSystems(code, osOnly), tools };
};
