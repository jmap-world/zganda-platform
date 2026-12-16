// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, type PlatformId } from "./platform";

/**
 * Where a layer job unpacks the layers below and installs its own, where it builds, and where the
 * build tools of `[[tool]]` are installed, beside the prefix and never inside it.
 */
export interface BuildPaths {
  readonly prefix: string;
  readonly work: string;
  readonly tools: string;
}

/** The directory Windows installs programs into, by its long name and its 8.3 short name. */
const PROGRAM_FILES = { long: "C:/Program Files", short: "C:/PROGRA~1" } as const;

/**
 * The fixed directories of every layer build, by operating system. A build writes these paths
 * into what it produces: Qt and others compile the prefix into their code, and clang writes the
 * path of each source file into ThinLTO bitcode whatever the prefix maps say. Building at the
 * same paths everywhere keeps an archive's bytes independent of where the repository is checked
 * out. On Linux the paths are inside the container; the macOS job creates `/opt/zp` with sudo.
 * Windows builds and keeps its tools on `D:`, which has the room, and installs under
 * `C:/Program Files`, where only an administrator can create a directory: a compiled-in path
 * under the prefix, such as a plugin directory a library searches, then names a directory no
 * other user of the machine can plant. The prefix is spelled by its 8.3 short name,
 * `C:/PROGRA~1`, because autotools builds do not handle a space in the prefix; CMake builds are
 * given its long name instead (see `longSpelling`). That holds only where `C:/Program Files` has
 * a short name; the Windows job checks that it does.
 */
export const BUILD_PATHS: Readonly<Record<Os, BuildPaths>> = {
  linux: { prefix: "/zp/prefix", tools: "/zp/tools", work: "/zp/work" },
  macos: { prefix: "/opt/zp/prefix", tools: "/opt/zp/tools", work: "/opt/zp/work" },
  windows: {
    prefix: `${PROGRAM_FILES.short}/zganda-platform`,
    tools: "D:/zp/tools",
    work: "D:/zp/work",
  },
};

/** The fixed directories of builds on a platform. */
export const buildPathsOf = (platform: PlatformId): BuildPaths =>
  BUILD_PATHS[PLATFORMS[platform].os];

/** A path with its leading directory `from` spelled `to`; any other path as it is. */
const respelled = (path: string, from: string, to: string): string => {
  if (path === from || path.startsWith(`${from}/`)) {
    return `${to}${path.slice(from.length)}`;
  }
  return path;
};

/**
 * A path with `C:/PROGRA~1` spelled by its long name, `C:/Program Files`; any other path as it
 * is. CMake builds are given the Windows prefix this way: CMake's `get_filename_component(...
 * ABSOLUTE)` replaces a short name by the long one, while `file(RELATIVE_PATH)` does not, so a
 * project that compares the two, as Qt does with its install directories, finds its own
 * directories outside a prefix spelled short.
 */
export const longSpelling = (path: string): string =>
  respelled(path, PROGRAM_FILES.short, PROGRAM_FILES.long);

/**
 * Every name under which builds write a path: as given, and under `C:/Program Files` by both its
 * long and its short name, whichever of them the path was given with. A hook given the prefix
 * by one name still finds what a build of another kind wrote by the other.
 */
export const namesOf = (path: string): string[] => [
  ...new Set([path, longSpelling(path), respelled(path, PROGRAM_FILES.long, PROGRAM_FILES.short)]),
];

/**
 * The fixed directories of a platform's builds, as `name=value` lines for a workflow step's
 * outputs, so that the workflow makes the directories the build uses without naming them again.
 * The two names of `C:/Program Files` come too: the Windows job checks that the short one names
 * the long one before it builds in the prefix.
 */
export const pathsOutput = (platform: PlatformId): string => {
  const { prefix, tools, work } = buildPathsOf(platform);
  return [
    `prefix=${prefix}`,
    `work=${work}`,
    `tools=${tools}`,
    `short-name=${PROGRAM_FILES.short}`,
    `long-name=${PROGRAM_FILES.long}`,
  ].join("\n");
};
