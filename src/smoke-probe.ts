// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type Variant } from "./platform";
import { BUILD_PATHS } from "./build-paths";
import { file } from "bun";
import { join } from "node:path/posix";
import { msys2Env } from "./tool-installs";

/** What the smoke program's CMake probe and CXX-Qt are given to find the variant's Qt and KDE. */

const isWindows = (variant: Variant): boolean => PLATFORMS[variant.platform].os === "windows";

/**
 * The variant's qmake. A Qt built with a host Qt installs a script that runs the host's qmake
 * for the variant, `qmake` or on Windows `qmake.bat`; a Qt built for the machine it runs on
 * installs the program itself.
 */
export const qmakeOf = async (variant: Variant, dir: string): Promise<string> => {
  if (!isWindows(variant)) {
    return join(dir, "bin", "qmake");
  }
  const program = join(dir, "bin", "qmake.exe");
  if (await file(program).exists()) {
    return program;
  }
  return join(dir, "bin", "qmake.bat");
};

/**
 * The gettext programs KI18n's CMake macros run in every project that finds its package, named
 * because KDE's FindGettext looks on PATH alone: apt's on Linux, the base layer's on macOS and
 * MSYS2's on Windows. The KDE layer's own builds are given the same.
 */
const gettextOptions = (variant: Variant, dir: string): string[] => {
  const { os } = PLATFORMS[variant.platform];
  let tools = { MSGFMT: "/usr/bin/msgfmt", MSGMERGE: "/usr/bin/msgmerge" };
  if (os === "macos") {
    tools = { MSGFMT: `${dir}/bin/msgfmt`, MSGMERGE: `${dir}/bin/msgmerge` };
  }
  if (os === "windows") {
    tools = msys2Env(BUILD_PATHS.windows.tools);
  }
  return [
    `-DGETTEXT_MSGFMT_EXECUTABLE=${tools.MSGFMT}`,
    `-DGETTEXT_MSGMERGE_EXECUTABLE=${tools.MSGMERGE}`,
  ];
};

/** FindZLIB's options on Windows, where zlib names its static library `libzs.lib`. */
const zlibOptions = (variant: Variant, dir: string): string[] => {
  let zlib = "libzs.lib";
  if (variant.kind === "debug") {
    zlib = "libzsd.lib";
  }
  return [`-DZLIB_LIBRARY=${dir}/lib/${zlib}`, `-DZLIB_INCLUDE_DIR=${dir}/include`];
};

/**
 * The probe's options for each system, as the KDE layer's builds have them: KI18n's libintl is
 * the base layer's static one, with the system's libiconv and CoreFoundation on macOS and the
 * base layer's libiconv on Windows, and on Windows FindZLIB is given the base layer's static
 * zlib by its file, `libzs.lib`, or `libzsd.lib` in a debug variant.
 */
export const probeOptions = (variant: Variant, dir: string): string[] => {
  const { os } = PLATFORMS[variant.platform];
  const include = `-DLibIntl_INCLUDE_DIRS=${dir}/include`;
  const gettext = gettextOptions(variant, dir);
  if (os === "macos") {
    const libintl = `${dir}/lib/libintl.a;-liconv;-Wl,-framework,CoreFoundation`;
    return [`-DLibIntl_LIBRARIES=${libintl}`, include, ...gettext];
  }
  if (os === "windows") {
    return [
      `-DLibIntl_LIBRARIES=${dir}/lib/intl.lib;${dir}/lib/iconv.lib`,
      include,
      ...zlibOptions(variant, dir),
      ...gettext,
    ];
  }
  return gettext;
};
