// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type Variant } from "../platform";
import { cmakeFence, cmakePython } from "../host-fence";
import { gettextOptions, libintlOptions, zlibOptions } from "../recipes/kde-consumer";
import { file } from "bun";
import { join } from "node:path/posix";

/** What the smoke program's CMake probe and CXX-Qt are given to find the variant's Qt and KDE. */

/**
 * The variant's qmake. A Qt built with a host Qt installs a script that runs the host's qmake
 * for the variant, `qmake` or on Windows `qmake.bat`; a Qt built for the machine it runs on
 * installs the program itself.
 */
export const qmakeOf = async (variant: Variant, dir: string): Promise<string> => {
  if (PLATFORMS[variant.platform].os !== "windows") {
    return join(dir, "bin", "qmake");
  }
  const program = join(dir, "bin", "qmake.exe");
  if (await file(program).exists()) {
    return program;
  }
  return join(dir, "bin", "qmake.bat");
};

/**
 * The probe's options for each system: the fence of the build machine's own libraries and
 * programs that the layers' CMake builds load, so that a package which leans on them fails here,
 * the Python they are given, mise's, by path, and the options of every project that finds the KDE
 * packages.
 */
export const probeOptions = (variant: Variant, dir: string, python?: string): string[] => {
  const { os } = PLATFORMS[variant.platform];
  const gettext = gettextOptions(os, dir);
  if (os === "macos") {
    return [
      ...cmakeFence(os),
      ...cmakePython(os, python, "the smoke program"),
      ...libintlOptions(os, dir),
      ...gettext,
    ];
  }
  if (os === "windows") {
    return [
      ...cmakeFence(os),
      ...cmakePython(os, python, "the smoke program"),
      ...libintlOptions(os, dir),
      ...zlibOptions(variant, dir),
      ...gettext,
    ];
  }
  return gettext;
};
