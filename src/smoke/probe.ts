// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type Variant } from "../platform";
import { cmakeFence, cmakePython } from "../host-fence";
import { gettextOptions, libintlOptions, zlibOptions } from "../recipes/kde-consumer";
import type { Toolchain } from "../flags";
import { join } from "node:path/posix";

/** What the smoke program's CMake probe and CXX-Qt are given to find the variant's Qt and KDE. */

/**
 * The variant's qmake: the wrapper the qt-base layer writes, which runs the host's qmake for the
 * variant's Qt, `bin/qmake`, or on Windows `bin/qmake.bat`. On Windows the path has backslashes:
 * a batch file runs under cmd.exe, which finds its own directory, `%~dp0`, from the path it was
 * started by, and CXX-Qt starts it by that path in quotes. Only a full path with backslashes is
 * certain to give the right directory there.
 */
export const qmakeOf = (variant: Variant, dir: string): string => {
  if (PLATFORMS[variant.platform].os === "windows") {
    return join(dir, "bin", "qmake.bat").replaceAll("/", "\\");
  }
  return join(dir, "bin", "qmake");
};

/** The programs the probe is given: the toolchain's archiver and ranlib, and mise's Python. */
export interface ProbeTools {
  readonly toolchain: Pick<Toolchain, "ar" | "ranlib">;
  readonly python?: string;
}

/**
 * The archiver and ranlib of the variant's toolchain, by absolute path, as the layers' CMake
 * builds have them. CMake reads the compilers from the environment but not the archiver: left to
 * itself on macOS it takes the system's `ar`, which cannot index the ThinLTO bitcode of a release
 * variant.
 */
const archiverOptions = (toolchain: ProbeTools["toolchain"]): string[] => [
  `-DCMAKE_AR=${toolchain.ar}`,
  `-DCMAKE_RANLIB=${toolchain.ranlib}`,
];

/**
 * The probe's options for each system: the fence of the build machine's own libraries and
 * programs that the layers' CMake builds load, so that a package which leans on them fails here,
 * the toolchain's archiver, the Python they are given, mise's, by path, and the options of every
 * project that finds the KDE packages.
 */
export const probeOptions = (variant: Variant, dir: string, tools: ProbeTools): string[] => {
  const { python, toolchain } = tools;
  const { os } = PLATFORMS[variant.platform];
  const gettext = gettextOptions(os, dir);
  if (os === "macos") {
    return [
      ...cmakeFence(os),
      ...archiverOptions(toolchain),
      ...cmakePython(os, python, "the smoke program"),
      ...libintlOptions(os, dir),
      ...gettext,
    ];
  }
  return [
    ...cmakeFence(os),
    ...archiverOptions(toolchain),
    ...cmakePython(os, python, "the smoke program"),
    ...libintlOptions(os, dir),
    ...zlibOptions(variant, dir),
    ...gettext,
  ];
};
