// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Os, Variant } from "../platform";
import { BUILD_PATHS } from "../build-paths";
import { msys2Env } from "../tool-installs";

/**
 * The CMake options that every project finding the KDE packages needs on each system: the KDE
 * layer's own builds and any program that links the layers, the smoke program among them.
 */

/**
 * KI18n's libintl is the base layer's static one, with what it links: on macOS the system's
 * libiconv and CoreFoundation, which it reads the user's languages from, and on Windows the base
 * layer's libiconv. Every build is given it, so that a project that finds KF6I18n's package again
 * finds the same library.
 */
export const libintlOptions = (os: Exclude<Os, "linux">, prefix: string): string[] => {
  const include = `-DLibIntl_INCLUDE_DIRS=${prefix}/include`;
  if (os === "macos") {
    return [
      `-DLibIntl_LIBRARIES=${prefix}/lib/libintl.a;-liconv;-Wl,-framework,CoreFoundation`,
      include,
    ];
  }
  return [`-DLibIntl_LIBRARIES=${prefix}/lib/intl.lib;${prefix}/lib/iconv.lib`, include];
};

/**
 * On Windows, FindZLIB, run by every project that finds KF6Archive's package, is given the base
 * layer's static zlib by its file, which zlib names `libzs.lib`, and `libzsd.lib` in a debug
 * build.
 */
export const zlibOptions = (variant: Variant, prefix: string): string[] => {
  let zlib = "libzs.lib";
  if (variant.kind === "debug") {
    zlib = "libzsd.lib";
  }
  return [`-DZLIB_LIBRARY=${prefix}/lib/${zlib}`, `-DZLIB_INCLUDE_DIR=${prefix}/include`];
};

/**
 * The gettext programs `msgfmt` and `msgmerge`, which KDE's i18n macros run in every project that
 * finds KF6I18n's package: apt's on Linux, the base layer's on macOS, and MSYS2's on Windows, where
 * MSYS2 is not on PATH. KDE's FindGettext looks for them on PATH alone, so they are named.
 */
export const gettextOptions = (os: Os, prefix: string): string[] => {
  let tools = { MSGFMT: "/usr/bin/msgfmt", MSGMERGE: "/usr/bin/msgmerge" };
  if (os === "macos") {
    tools = { MSGFMT: `${prefix}/bin/msgfmt`, MSGMERGE: `${prefix}/bin/msgmerge` };
  }
  if (os === "windows") {
    tools = msys2Env(BUILD_PATHS.windows.tools);
  }
  return [
    `-DGETTEXT_MSGFMT_EXECUTABLE=${tools.MSGFMT}`,
    `-DGETTEXT_MSGMERGE_EXECUTABLE=${tools.MSGMERGE}`,
  ];
};
