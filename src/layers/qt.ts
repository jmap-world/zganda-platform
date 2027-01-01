// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerHook, PackContext } from "./index";
import { type Os, PLATFORMS } from "../platform";
import { type PruneRules, trackInstalls } from "./prune";
import { RefusalError, mapInBatches } from "../lib";
import type { BuildContext } from "../recipes";
import { HOST_DIR } from "../recipes/qt";
import { availableParallelism } from "node:os";
import { file } from "bun";
import { join } from "node:path/posix";
import { relocateText } from "./media";
import { walkTree } from "../tree";
import { writeHostQmlPath } from "./qt-host-qml";
import { writeQmake } from "./qt-qmake";

/**
 * The two Qt layers' work around their recipes. Qt writes the prefix it was built in into its
 * CMake and qmake files: the prefix itself, FFmpeg's directory, the compilers, the host's Qt.
 * After each module those files are made to find the prefix from where the layer is unpacked,
 * and the path of qtbase's deleted source tree is dropped. The programs that only the build or
 * Qt's own developers use are not packed. The qt-base layer adds the variant's qmake
 * (`writeQmake`), which Qt does not install, and the qt-tools-rest layer tells the host's QML
 * tools where the QML modules are (`writeHostQmlPath`).
 */

const HOST = `${HOST_DIR}/`;
const NONE = 0;
const ONE_UP = 1;

/** The qmake files, whose paths qmake reads relative to the Qt it belongs to. */
const QMAKE_FILE = /\.(?:pri|prl)$/u;
/** The CMake package files, each in a directory of its own under `lib/cmake/`. */
const CMAKE_FILE = /^(?:host\/)?lib\/cmake\/[^/]+\/[^/]+\.cmake$/u;
/**
 * The path of qtbase's source tree, which the build deletes. Qt reads it only if the directory
 * exists, so an empty path is what a later build would find in any case.
 */
const SOURCE_TREE = /^set\(QT_SOURCE_TREE "[^"\n]*"/mu;
const NO_SOURCE_TREE = 'set(QT_SOURCE_TREE ""';

/**
 * A Qt CMake or qmake file made to find the prefix from where the layer is unpacked. A file of the
 * host's Qt, in `host/`, finds `host/` as its own prefix, and the prefix of the layers below one
 * directory further up.
 */
const relocatedQt = (path: string, text: string, prefix: string): string => {
  let kind: "cmake" | "pri" = "cmake";
  if (QMAKE_FILE.test(path)) {
    kind = "pri";
  }
  const tree = text.replace(SOURCE_TREE, NO_SOURCE_TREE);
  if (!path.startsWith(HOST)) {
    return relocateText(tree, kind, prefix);
  }
  const host = relocateText(tree, kind, `${prefix}/${HOST_DIR}`);
  return relocateText(host, kind, { above: ONE_UP, prefix });
};

const isQtTextFile = (path: string): boolean => QMAKE_FILE.test(path) || CMAKE_FILE.test(path);

/** Rewrites the CMake and qmake files among `paths` that hold the prefix, a few at a time. */
const relocateQtFiles = async (prefix: string, paths: readonly string[]): Promise<void> => {
  const qtFiles = paths.filter((path) => isQtTextFile(path));
  await mapInBatches(qtFiles, availableParallelism(), async (path) => {
    const target = file(join(prefix, path));
    const text = await target.text();
    const done = relocatedQt(path, text, prefix);
    if (done !== text) {
      await target.write(done);
    }
  });
};

export const filesIn = async (prefix: string): Promise<Set<string>> => {
  const entries = await walkTree(prefix);
  return new Set(entries.map((entry) => entry.path));
};

/** The layers of the variant's Qt, QtPdf's included. */
export type VariantQtLayer = "qt-base" | "qt-declarative" | "qt-rest" | "qtpdf";

/**
 * The rules of a layer of the variant's Qt: qttranslations must install Qt's catalogues. Not
 * shipped are the programs a module builds for its own developers, such as `qml`, the wrappers
 * of Qt's CMake, which name the prefix they were installed in, and the documentation's
 * configuration.
 */
const qtRulesOf = (layer: VariantQtLayer): PruneRules => ({
  kept: { qttranslations: ["translations/qtbase_de.qm", "translations/"] },
  layer,
  unshipped: ["bin/", "doc/", "libexec/"],
});

/** What no layer of the host's Qt ships: its documentation and its pkg-config files. */
const HOST_UNSHIPPED: readonly string[] = [`${HOST}doc/`, `${HOST}lib/pkgconfig/`];

/** The rules of the first layer of the host's Qt. */
const QT_TOOLS_BASE_RULES: PruneRules = {
  kept: {},
  layer: "qt-tools-base",
  unshipped: HOST_UNSHIPPED,
};

/** The rules of the second: the Linguist program is built with the tools but not needed. */
const QT_TOOLS_REST_RULES: PruneRules = {
  kept: {},
  layer: "qt-tools-rest",
  unshipped: [`${HOST}bin/linguist`, `${HOST}bin/Linguist.app/`, ...HOST_UNSHIPPED],
};

/**
 * The programs a module of the `qt-tools-rest` layer must install, by where Qt puts them: the
 * translation tools of qttools, since ECM needs lconvert for KDE's Qt catalogues, and the QML
 * compilers of qtdeclarative, with which an application compiles its QML ahead of time:
 * qmlcachegen, which writes C++ for the bindings and functions it can type, and qmltc, which
 * writes a C++ class for a QML type.
 */
const HOST_TOOLS: Readonly<Record<string, Readonly<Record<"bin" | "libexec", readonly string[]>>>> =
  {
    qtdeclarative: { bin: ["qmltc"], libexec: ["qmlcachegen"] },
    qttools: { bin: ["lconvert", "lrelease", "lupdate"], libexec: [] },
  };

/**
 * The paths of the programs a module must install, in the host's Qt. On Windows Qt puts its helper
 * programs in `bin` too, and every program has the `.exe` suffix.
 */
const hostToolPaths = (ctx: BuildContext): string[] => {
  const tools = HOST_TOOLS[ctx.component.name];
  if (!tools) {
    return [];
  }
  let suffix = "";
  let libexec = "libexec";
  if (ctx.variant && PLATFORMS[ctx.variant.platform].os === "windows") {
    suffix = ".exe";
    libexec = "bin";
  }
  return [
    ...tools.bin.map((name) => `${HOST}bin/${name}${suffix}`),
    ...tools.libexec.map((name) => `${HOST}${libexec}/${name}${suffix}`),
  ];
};

/** Refuses a module of the `qt-tools-rest` layer that did not install one of its programs. */
const checkHostTools = async (ctx: BuildContext): Promise<void> => {
  const paths = hostToolPaths(ctx);
  const found = await Promise.all(
    paths.map(async (path) => {
      const exists = await file(join(ctx.prefix, path)).exists();
      return exists;
    }),
  );
  const missing = paths.filter((_path, index) => found[index] !== true);
  if (missing.length > NONE) {
    throw new RefusalError(`${ctx.component.name} did not install ${missing.join(", ")}`);
  }
};

/** The system of a Qt layer, which is always built for a variant. */
const osOf = (ctx: PackContext): Os => {
  if (!ctx.variant) {
    throw new Error("a Qt layer was packed with no variant");
  }
  return PLATFORMS[ctx.variant.platform].os;
};

/** The hooks every Qt layer has, each of them. */
export type QtHook = Required<Pick<LayerHook, "afterComponent" | "beforeComponent" | "beforePack">>;

/** The hooks of a Qt layer's build with `rules`, with the state that build keeps. */
const hookOf = (rules: PruneRules): QtHook => {
  const tracker = trackInstalls(rules);
  let before: Readonly<Set<string>> = new Set();
  return {
    afterComponent: async (ctx): Promise<void> => {
      await tracker.afterComponent(ctx);
      if (rules.layer === "qt-tools-rest") {
        await checkHostTools(ctx);
      }
      const now = await filesIn(ctx.prefix);
      await relocateQtFiles(
        ctx.prefix,
        [...now].filter((path) => !before.has(path)),
      );
    },
    beforeComponent: async (ctx): Promise<void> => {
      await tracker.beforeComponent(ctx);
      before = await filesIn(ctx.prefix);
    },
    beforePack: async (ctx): Promise<void> => {
      await tracker.beforePack(ctx.prefix);
      if (rules.layer === "qt-base") {
        await writeQmake(ctx.prefix, osOf(ctx));
      }
      if (rules.layer === "qt-tools-rest") {
        await writeHostQmlPath(ctx.prefix, osOf(ctx));
      }
    },
  };
};

/** The hooks of one build of a layer of the variant's Qt. */
export const qtHook = (layer: VariantQtLayer): QtHook => hookOf(qtRulesOf(layer));

/** The hooks of one build of the `qt-tools-base` layer. */
export const qtToolsBaseHook = (): LayerHook => hookOf(QT_TOOLS_BASE_RULES);

/** The hooks of one build of the `qt-tools-rest` layer. */
export const qtToolsRestHook = (): LayerHook => hookOf(QT_TOOLS_REST_RULES);
