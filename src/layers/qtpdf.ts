// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, FlagsView } from "../recipes";
import type { LayerHook, PackContext } from "./index";
import { PLATFORMS, type Variant } from "../platform";
import { basename, dirname, join } from "node:path/posix";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { filesIn, qtHook } from "./qt";
import { RefusalError } from "../lib";
import type { Toolchain } from "../flags";
import { file } from "bun";
import { optionsFor } from "../pins";
import { refuseOtherRuntimes } from "../checks/c-runtime";

/**
 * The `qtpdf` layer's work around Qt's recipe, beyond what every layer of the variant's Qt does.
 *
 * - On Linux, Qt builds gn, Chromium's build tool, as a project of its own whose build passes
 *   only the compiler, and Chromium's host tools are linked with Chromium's link flags alone.
 *   Clang reads a configuration file beside itself on every run, so the toolchain layer's
 *   `clang` and `clang++` are given one for as long as QtPdf builds, holding the link flags that
 *   take the toolchain layer's libc++ and run time. The variant's compile flags reach the objects
 *   of Chromium's target toolchain through Qt's `webengine_pass_extra_cmake_flags`, not through
 *   this file; a patch keeps them from the host tools.
 * - QtPdf's installed CMake package and qmake file name two response files of the build tree,
 *   which the linker reads; they are copied into the package and named there.
 * - On Windows, the C runtime every object of QtPdf's libraries asks for is checked to be the
 *   static one, which the rest of the variant uses: Chromium's code chooses its runtime itself.
 */

const NONE = 0;

/** The option pair inside which clang reports no flag as unused. */
const NO_UNUSED_START = "--start-no-unused-arguments";
const NO_UNUSED_END = "--end-no-unused-arguments";

/**
 * The flags of a link that choose the linker, the C++ library and the run-time libraries. The
 * sanitizer runtimes are not among them: a program linked with one checks for leaks at exit.
 */
const LIBRARY_CHOICE =
  /^(?:-fuse-ld=|-stdlib=|-rtlib=|-unwindlib=|-static-lib|-Wl,-B(?:static|dynamic)$|-l)/u;

const LIBCXX = "-stdlib=libc++";

/**
 * The text of the configuration file clang reads on every run while QtPdf builds on Linux: the
 * flags with which a link takes the toolchain layer's static libc++ and its run time. gn and
 * Chromium's host tools are linked with them. Both run during the build, and neither carries the
 * variant's sanitizers: gn's build passes only the compiler, and the host tools keep Chromium's
 * own compile flags, which turn the sanitizers off outside the target toolchain. An ASan runtime
 * in gn would report gn's memory at exit as leaked and stop the build. In a compile the link
 * flags do nothing, so they stand between the pair of options that keeps clang from warning
 * about them.
 */
export const clangConfig = (flags: FlagsView): string => {
  if (!flags.ldflags.includes(LIBCXX)) {
    throw new RefusalError(
      `the clang configuration is for a Linux variant, whose links take libc++ with ${LIBCXX}`,
    );
  }
  const links = flags.ldflags.filter((flag) => LIBRARY_CHOICE.test(flag));
  return [NO_UNUSED_START, ...links, NO_UNUSED_END, ""].join("\n");
};

/** The file of a CMake package, and a qmake library or module file. */
const CMAKE_FILE = /^lib\/cmake\/[^/]+\/[^/]+\.cmake$/u;
const QMAKE_FILE = /\.(?:prl|pri)$/u;

/** A response file of QtPdf's build tree that its installed link line names, as `@<path>`. */
const RSP_REFERENCE = /@(?<path>[^\s"';>]*\/(?<name>QtPdf_(?:ldir|libs)\.rsp))/gu;

/** Where the response files are kept in the prefix, beside QtPdf's CMake package. */
const RSP_DIR = "lib/cmake/Qt6Pdf/rsp";

type RspStyle = "cmake" | "prl";

const RSP_PLACE: Readonly<Record<RspStyle, string>> = {
  cmake: `\${_IMPORT_PREFIX}/${RSP_DIR}`,
  prl: `$$[QT_INSTALL_PREFIX]/${RSP_DIR}`,
};

const isIn = (path: string, dir: string): boolean => path.startsWith(`${dir}/`);

/** The text each match of a global pattern captured in its group `name`, in order. */
const captured = (pattern: Readonly<RegExp>, text: string, name: string): string[] => {
  const search = new RegExp(pattern.source, pattern.flags);
  const found: string[] = [];
  for (let match = search.exec(text); match; match = search.exec(text)) {
    const { [name]: value = "" } = match.groups ?? {};
    found.push(value);
  }
  return found;
};

/**
 * A text in which each response file of QtPdf's build tree, `@<buildDir>/…/QtPdf_ldir.rsp` or
 * `QtPdf_libs.rsp`, is named where the prefix keeps it instead: from the prefix CMake's package
 * finds (`cmake`) or from the prefix qmake finds (`prl`).
 */
export const rewriteRsp = (text: string, buildDir: string, style: RspStyle): string =>
  text.replaceAll(RSP_REFERENCE, (reference: string, path: string, name: string) => {
    if (!isIn(path, buildDir)) {
      return reference;
    }
    return `@${RSP_PLACE[style]}/${name}`;
  });

/** The response files of the build tree that a text names. */
const rspFilesIn = (text: string, buildDir: string): string[] =>
  captured(RSP_REFERENCE, text, "path").filter((path) => isIn(path, buildDir));

/** A `webengine_system_*` feature that a `configure.cmake` defines. */
const SYSTEM_FEATURE = /qt_feature\("webengine-system-(?<name>[a-z0-9-]+)"/gu;

const systemOption = (name: string): string =>
  `-DFEATURE_webengine_system_${name.replaceAll("-", "_")}`;

/**
 * The option of each `webengine_system_*` feature of Qt WebEngine's `configure.cmake` that
 * `options` leaves unset. An unset feature would take whatever library the build machine has, in
 * place of Chromium's bundled copy.
 */
const unsetSystemFeatures = (configure: string, options: readonly string[]): string[] =>
  captured(SYSTEM_FEATURE, configure, "name")
    .map((name) => systemOption(name))
    .filter((option) => !options.some((given) => given.startsWith(`${option}=`)));

const refuseUnsetFeatures = async (ctx: BuildContext, variant: Variant): Promise<void> => {
  const configure = await file(join(ctx.source, "configure.cmake")).text();
  const unset = unsetSystemFeatures(configure, optionsFor(ctx.component, variant));
  if (unset.length > NONE) {
    const wanted = unset.map((option) => `${option}=OFF`).join(", ");
    throw new RefusalError(
      `Qt WebEngine ${ctx.component.version} defines system library features its pin does not set: add ${wanted} to its options`,
    );
  }
};

const styleOf = (path: string): RspStyle => {
  if (QMAKE_FILE.test(path)) {
    return "prl";
  }
  return "cmake";
};

/** Copies each response file to where the prefix keeps it. */
const copyResponseFiles = async (prefix: string, paths: readonly string[]): Promise<void> => {
  await mkdir(join(prefix, RSP_DIR), { recursive: true });
  await Promise.all(
    paths.map(async (path) => {
      await copyFile(path, join(prefix, RSP_DIR, basename(path)));
    }),
  );
};

/**
 * Copies the response files the installed package files name from the build tree into the
 * prefix, and names them there, before the build tree is deleted. On macOS, where QtPdf is a
 * single archive, and on Windows, no installed file names one, and nothing changes.
 */
const keepResponseFiles = async (ctx: BuildContext, added: readonly string[]): Promise<void> => {
  const packageFiles = added.filter((path) => CMAKE_FILE.test(path) || QMAKE_FILE.test(path));
  const texts = await Promise.all(
    packageFiles.map(async (path): Promise<Readonly<{ path: string; text: string }>> => {
      const text = await file(join(ctx.prefix, path)).text();
      return { path, text };
    }),
  );
  const named = new Set(texts.flatMap(({ text }) => rspFilesIn(text, ctx.build)));
  if (named.size === NONE) {
    return;
  }
  await copyResponseFiles(ctx.prefix, [...named]);
  await Promise.all(
    texts.map(async ({ path, text }) => {
      const done = rewriteRsp(text, ctx.build, styleOf(path));
      if (done !== text) {
        await file(join(ctx.prefix, path)).write(done);
      }
    }),
  );
};

const isOn = (os: "linux" | "windows", variant?: Variant): boolean => {
  if (!variant) {
    return false;
  }
  return PLATFORMS[variant.platform].os === os;
};

/** Clang's configuration files beside the toolchain layer's `clang` and `clang++`. */
const configFiles = (toolchain: Toolchain): string[] => [
  join(dirname(toolchain.cxx), "clang++.cfg"),
  join(dirname(toolchain.cc), "clang.cfg"),
];

const writeConfigs = async (flags: FlagsView, toolchain: Toolchain): Promise<void> => {
  const text = clangConfig(flags);
  await Promise.all(
    configFiles(toolchain).map(async (path) => {
      await file(path).write(text);
    }),
  );
};

const deleteConfigs = async (ctx: PackContext): Promise<void> => {
  if (!ctx.toolchain || !isOn("linux", ctx.variant)) {
    return;
  }
  await Promise.all(
    configFiles(ctx.toolchain).map(async (path) => {
      await rm(path, { force: true });
    }),
  );
};

/**
 * Refuses a source that defines a system library feature the pin leaves unset, and on Linux
 * gives clang its configuration.
 */
const prepareBuild = async (ctx: BuildContext): Promise<void> => {
  const { flags, toolchain, variant } = ctx;
  if (!flags || !toolchain || !variant) {
    throw new RefusalError("the qtpdf layer is built for a variant, with its flags and toolchain");
  }
  await refuseUnsetFeatures(ctx, variant);
  if (isOn("linux", variant)) {
    await writeConfigs(flags, toolchain);
  }
};

/** Keeps the response files, and on Windows checks the C runtime, of what QtPdf installed. */
const finishBuild = async (ctx: BuildContext, added: readonly string[]): Promise<void> => {
  await keepResponseFiles(ctx, added);
  if (isOn("windows", ctx.variant)) {
    await refuseOtherRuntimes(ctx.prefix, added);
  }
};

/**
 * The hooks of one build of the `qtpdf` layer, around those of every layer of the variant's Qt.
 * Clang's configuration is written before the prefix is listed, so that it is not taken for
 * something QtPdf installed, and deleted before packing.
 */
export const qtPdfHook = (): LayerHook => {
  const qt = qtHook("qtpdf");
  let before: Readonly<Set<string>> = new Set();
  return {
    afterComponent: async (ctx): Promise<void> => {
      const now = await filesIn(ctx.prefix);
      await finishBuild(
        ctx,
        [...now].filter((path) => !before.has(path)),
      );
      await qt.afterComponent(ctx);
    },
    beforeComponent: async (ctx): Promise<void> => {
      await prepareBuild(ctx);
      before = await filesIn(ctx.prefix);
      await qt.beforeComponent(ctx);
    },
    beforePack: async (ctx): Promise<void> => {
      await deleteConfigs(ctx);
      await qt.beforePack(ctx);
    },
  };
};
