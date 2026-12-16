// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, Step } from "./common";
import { type Component, optionsFor } from "../pins";
import { type Os, PLATFORMS, type Variant } from "../platform";
import { BUILD_PATHS } from "../build-paths";
import { HOST_DIR } from "./qt";
import { cmakeSteps } from "./cmake";
import { msys2Env } from "../tool-installs";

/** Where a KDE build finds the layers below, and the checkout that holds its CMake helpers. */
export interface KdePlaces {
  readonly prefix: string;
  readonly repoRoot: string;
}

/**
 * The options every KDE build has, whatever its platform: a static build with no tests,
 * documentation, examples, Qt Designer plugins or Python bindings. Translations are built.
 *
 * QML modules and Qt plugins go where the variant's Qt keeps its own, so that one import path
 * and one plugin path cover both. ECM asks Qt's `qtpaths` for those directories, but the
 * `qtpaths` a cross-built Qt names is the host's, in `host/`, whose answers would install them
 * there; the directories are given instead, as Qt lays them out under the prefix. They are typed
 * `PATH` on the command line: CMake turns an untyped relative value of a `PATH` cache variable
 * into an absolute path below the directory configure runs in.
 */
const COMMON: readonly string[] = [
  "-DBUILD_SHARED_LIBS=OFF",
  "-DBUILD_TESTING=OFF",
  "-DBUILD_QCH=OFF",
  "-DBUILD_DOCS=OFF",
  "-DBUILD_EXAMPLES=OFF",
  "-DBUILD_DESIGNERPLUGIN=OFF",
  "-DBUILD_PYTHON_BINDINGS=OFF",
  "-DCMAKE_DISABLE_FIND_PACKAGE_KF6DocTools=ON",
  "-DCMAKE_DISABLE_FIND_PACKAGE_Qt6Designer=ON",
  "-DKDE_INSTALL_USE_QT_SYS_PATHS=ON",
  "-DKDE_INSTALL_QTPLUGINDIR:PATH=plugins",
  "-DKDE_INSTALL_QMLDIR:PATH=qml",
  "-DKDE_INSTALL_QTMETATYPESDIR:PATH=metatypes",
  "-DECM_MKSPECS_INSTALL_DIR:PATH=mkspecs/modules",
];

/**
 * The options of every KDE build on Linux: Wayland without X11, under each name the projects
 * use for it, and `find-installed.cmake` run before each project, since many KF6 package files do
 * not find what their static link interface names.
 */
const linuxOptions = ({ repoRoot }: KdePlaces): string[] => [
  "-DWITH_X11=OFF",
  "-DWITHOUT_X11=ON",
  "-DWITH_WAYLAND=ON",
  `-DCMAKE_PROJECT_INCLUDE=${repoRoot}/cmake/find-installed.cmake`,
];

/**
 * KI18n's libintl is the base layer's static one, with what it links: on macOS the system's
 * libiconv and CoreFoundation, which it reads the user's languages from, and on Windows the base
 * layer's libiconv. Every build is given it, so that a project that finds KF6I18n's package again
 * finds the same library.
 */
const libintlOptions = (os: Os, { prefix }: KdePlaces): string[] => {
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
 * The options of every KDE build on Windows.
 * - ECM packs Kirigami's application template with GNU tar when it finds one, and Git's GNU tar
 *   reads `D:/` in an archive name as a remote host; Windows' own tar is not GNU tar, so ECM
 *   packs with `cmake -E tar` instead.
 * - FindZLIB, run by every project that finds KF6Archive's package, is given the base layer's
 *   static zlib by its file, which zlib names `libzs.lib`, and `libzsd.lib` in a debug build.
 */
const windowsOptions = (variant: Variant, places: KdePlaces): string[] => {
  let zlib = "libzs.lib";
  if (variant.kind === "debug") {
    zlib = "libzsd.lib";
  }
  return [
    "-D_tar_executable=C:/Windows/System32/tar.exe",
    `-DZLIB_LIBRARY=${places.prefix}/lib/${zlib}`,
    `-DZLIB_INCLUDE_DIR=${places.prefix}/include`,
    ...libintlOptions("windows", places),
  ];
};

/**
 * The gettext programs `msgfmt` and `msgmerge`, which KDE's i18n macros run in every project that
 * finds KF6I18n's package: apt's on Linux, the base layer's on macOS, and MSYS2's on Windows, where
 * MSYS2 is not on PATH. KDE's FindGettext looks for them on PATH alone, so they are named.
 */
const gettextOptions = (os: Os, { prefix }: KdePlaces): string[] => {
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

/** The options of each operating system's KDE builds. */
const osOptions = (variant: Variant, places: KdePlaces): string[] => {
  const { os } = PLATFORMS[variant.platform];
  if (os === "linux") {
    return linuxOptions(places);
  }
  if (os === "macos") {
    return libintlOptions(os, places);
  }
  return windowsOptions(variant, places);
};

/**
 * A KDE component's options for a variant: those every KDE build has, then the host's Qt, whose
 * tools the build runs, and the component's own last, so that they decide.
 */
export const kdeOptions = (entry: Component, variant: Variant, places: KdePlaces): string[] => [
  ...COMMON,
  ...osOptions(variant, places),
  ...gettextOptions(PLATFORMS[variant.platform].os, places),
  `-DQT_HOST_PATH=${places.prefix}/${HOST_DIR}`,
  ...optionsFor(entry, variant),
];

/** Builds a KDE project into the prefix, with the options of every KDE build and its own. */
export const kde = (ctx: BuildContext): Step[] =>
  cmakeSteps(ctx, {
    install: ctx.prefix,
    optionsOf: (compiled) =>
      kdeOptions(ctx.component, compiled.variant, { prefix: ctx.prefix, repoRoot: ctx.repoRoot }),
    recipe: "kde",
    search: [ctx.prefix],
  });
