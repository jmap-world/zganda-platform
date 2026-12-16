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
 * `C:/PROGRA~1`, because autotools builds do not handle a space in the prefix. That holds only
 * where `C:/Program Files` has a short name; the Windows job checks that it does.
 */
export const BUILD_PATHS: Readonly<Record<Os, BuildPaths>> = {
  linux: { prefix: "/zp/prefix", tools: "/zp/tools", work: "/zp/work" },
  macos: { prefix: "/opt/zp/prefix", tools: "/opt/zp/tools", work: "/opt/zp/work" },
  windows: {
    prefix: "C:/PROGRA~1/zganda-platform",
    tools: "D:/zp/tools",
    work: "D:/zp/work",
  },
};

/** The fixed directories of builds on a platform. */
export const buildPathsOf = (platform: PlatformId): BuildPaths =>
  BUILD_PATHS[PLATFORMS[platform].os];
