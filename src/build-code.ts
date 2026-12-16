// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run, sha256File } from "./lib";
import { isTable, readTable } from "./toml-table";
import { Glob } from "bun";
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
  "!src/oci.ts",
  "!src/oci-index.ts",
  "!src/oci-names.ts",
  "!src/oci-push.ts",
  "!src/oci-verify.ts",
  "!src/publish.ts",
  "!src/publish/**",
  "!src/compare.ts",
  "!src/smoke.ts",
  "!src/smoke-build.ts",
  "!src/smoke-matrix.ts",
  "!src/smoke-probe.ts",
  "!src/desktop.ts",
  "!src/plan.ts",
  "!src/blocked.ts",
  "!src/job.ts",
  "!src/pin-sums.ts",
  "!src/build-tools-pin.ts",
  "!src/checks/hardening.ts",
  "!src/checks/needs.ts",
  "!src/checks/llvm.ts",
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
  /** Repository path → sha256, for each file `BUILD_CODE` selects. */
  readonly code: Readonly<Record<string, string>>;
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

/** The build code, build tools and run-time packages of the repository at `root`. */
export const readRepository = async (root: string): Promise<Repository> => {
  const paths = await codePaths(root);
  if (paths.length === NONE) {
    throw new RefusalError(
      `git tracks no build code under ${root}/src: pass the repository's root`,
    );
  }
  const [code, tools, packages] = await Promise.all([
    sumsOf(root, paths),
    buildToolVersions(root),
    runtimePackages(root),
  ]);
  return { code, packages, root, tools };
};
