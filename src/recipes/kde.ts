// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, Step } from "./common";
import { type Component, optionsFor } from "../pins";
import { PLATFORMS, type Variant } from "../platform";
import { gettextOptions, libintlOptions, zlibOptions } from "./kde-consumer";
import { HOST_DIR } from "./qt";
import { cmakeSteps } from "./cmake";

/** Where a KDE build finds the layers below, and the checkout that holds its CMake helpers. */
export interface KdePlaces {
  readonly prefix: string;
  readonly repoRoot: string;
}

/**
 * The options every KDE build has, whatever its platform: a static build with no tests,
 * documentation, examples, Qt Designer plugins or Python bindings. Translations are built.
 *
 * ECM's application templates, the KDevelop and KAppTemplate project skeletons that Kirigami,
 * Kirigami Addons and KIO ship, are not packed: they are of no use to a program linking the
 * libraries, and packing them runs `tar -j`, which needs a `bzip2` program the build does not
 * otherwise use.
 *
 * QML modules and Qt plugins go where the variant's Qt keeps its own, so that one import path
 * and one plugin path cover both. ECM asks Qt's `qtpaths` for those directories, but the
 * `qtpaths` a cross-built Qt names is the host's, in `host/`, whose answers would install them
 * there; the directories are given instead, as Qt lays them out under the prefix. They are typed
 * `PATH` on the command line: CMake turns an untyped relative value of a `PATH` cache variable
 * into an absolute path below the directory configure runs in.
 *
 * ECM's `KDECMakeSettings` gives every program and library it installs on Linux and macOS a run
 * path to the prefix's `lib`, for the shared libraries a KDE build would install there. The
 * layers hold static libraries only, so the run path finds nothing, and it names the build
 * machine's prefix, which no consumer has: it is turned off.
 */
const COMMON: readonly string[] = [
  "-DBUILD_SHARED_LIBS=OFF",
  "-DBUILD_TESTING=OFF",
  "-DBUILD_QCH=OFF",
  "-DBUILD_DOCS=OFF",
  "-DBUILD_EXAMPLES=OFF",
  "-DBUILD_DESIGNERPLUGIN=OFF",
  "-DBUILD_PYTHON_BINDINGS=OFF",
  "-DKDE_INSTALL_APP_TEMPLATES=OFF",
  "-DKDE_SKIP_RPATH_SETTINGS=ON",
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

/** The options of every KDE build on Windows. */
const windowsOptions = (variant: Variant, { prefix }: KdePlaces): string[] => [
  ...zlibOptions(variant, prefix),
  ...libintlOptions("windows", prefix),
];

/** The options of each operating system's KDE builds. */
const osOptions = (variant: Variant, places: KdePlaces): string[] => {
  const { os } = PLATFORMS[variant.platform];
  if (os === "linux") {
    return linuxOptions(places);
  }
  if (os === "macos") {
    return libintlOptions(os, places.prefix);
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
  ...gettextOptions(PLATFORMS[variant.platform].os, places.prefix),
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
