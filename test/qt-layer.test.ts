// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dirname, join } from "node:path/posix";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { qtHook, qtToolsBaseHook, qtToolsRestHook } from "../src/layers/qt";
import type { BuildContext } from "../src/recipes";
import type { LayerHook } from "../src/layers/index";
import type { LayerName } from "../src/pins";
import { QT } from "./component-fixture";
import { contextOf } from "./recipe-support";
import { expectRefusal } from "./pins-support";
import { file } from "bun";
import { tmpdir } from "node:os";

const macosVariant = (): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "macos");
  if (!found) {
    throw new Error("VARIANTS has no macOS variant");
  }
  return found;
};
const MACOS = macosVariant();

let root = "";
let prefix = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zp-qt-hook-"));
  prefix = join(root, "prefix");
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const windowsVariant = (): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "windows");
  if (!found) {
    throw new Error("VARIANTS has no Windows variant");
  }
  return found;
};
const WINDOWS = windowsVariant();

const contextFor = (name: string, layer: LayerName, variant: Variant = MACOS): BuildContext => {
  const component = Object.assign(globalThis.structuredClone(QT), { layers: [layer], name });
  return Object.assign(contextOf(variant, component), { layer, prefix });
};

/** Runs a module through the hooks, with `install` holding each file its install writes. */
const build = async (
  hook: LayerHook,
  ctx: BuildContext,
  install: Readonly<Record<string, string>>,
): Promise<void> => {
  if (!hook.beforeComponent || !hook.afterComponent) {
    throw new Error("the layer has no component hooks");
  }
  await mkdir(prefix, { recursive: true });
  await hook.beforeComponent(ctx);
  await Promise.all(
    Object.entries(install).map(async ([path, text]: readonly [string, string]) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await file(join(prefix, path)).write(text);
    }),
  );
  await hook.afterComponent(ctx);
};

const packed = async (hook: LayerHook, variant: Variant = MACOS): Promise<void> => {
  if (!hook.beforePack) {
    throw new Error("the layer has no pack hook");
  }
  await hook.beforePack({ prefix, variant });
};

const textOf = async (path: string): Promise<string> => {
  const text = await file(join(prefix, path)).text();
  return text;
};

const exists = async (path: string): Promise<boolean> => {
  const found = await file(join(prefix, path)).exists();
  return found;
};

/** What CMake's `CMAKE_CURRENT_LIST_DIR` is written as in a package file. */
const LIST_DIR = `\${CMAKE_CURRENT_LIST_DIR}`;
const EXTRA = "lib/cmake/Qt6BuildInternals/QtBuildInternalsExtra.cmake";
const FFMPEG_CMAKE =
  "lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake";
const FFMPEG_PRI = "mkspecs/modules/qt_lib_multimedia_private.pri";

/** QtBuildInternalsExtra.cmake as qtbase installs it into `qtPrefix`, built from `sources`. */
const buildInternals = (qtPrefix: string, sources: string): string =>
  [
    `    set(qtbi_orig_prefix "${qtPrefix}")`,
    `set(QT_SOURCE_TREE "${sources}" CACHE PATH`,
    '"A path to the source tree of the previously configured QtBase project." FORCE)',
    "",
  ].join("\n");

describe("the qt-base layer's qtbase", () => {
  test("its build internals find the prefix where the layer is unpacked, and no source tree", async () => {
    await build(qtHook("qt-base"), contextFor("qtbase", "qt-base"), {
      [EXTRA]: buildInternals(prefix, "/zp/work/qtbase/source"),
      "lib/cmake/Qt6/Qt6Dependencies.cmake": `set(__qt_platform_initial_qt_host_path "${prefix}/host")\n`,
      "mkspecs/modules/qt_lib_core_private.pri": `QMAKE_LIBS_ICU = -L"${prefix}/lib" -licuuc\n`,
    });
    const extra = await textOf(EXTRA);
    expect(extra).toContain(`set(qtbi_orig_prefix "${LIST_DIR}/../../..")`);
    expect(extra).toContain('set(QT_SOURCE_TREE "" CACHE PATH');
    expect(extra).not.toContain("/zp/work");
    expect(await textOf("lib/cmake/Qt6/Qt6Dependencies.cmake")).toBe(
      `set(__qt_platform_initial_qt_host_path "${LIST_DIR}/../../../host")\n`,
    );
    expect(await textOf("mkspecs/modules/qt_lib_core_private.pri")).toBe(
      'QMAKE_LIBS_ICU = -L"$$[QT_INSTALL_PREFIX]/lib" -licuuc\n',
    );
  });
});

describe("the qt-declarative and qt-rest layers", () => {
  test("Qt Multimedia's files name the prefix's FFmpeg relative to where they are", async () => {
    await build(qtHook("qt-rest"), contextFor("qtmultimedia", "qt-rest"), {
      [FFMPEG_CMAKE]: `set(__qt_initially_configured_ffmpeg_dir "${prefix}")\n`,
      [FFMPEG_PRI]: `QMAKE_INCDIR_FFMPEG = ${prefix}/include\n`,
    });
    expect(await textOf(FFMPEG_CMAKE)).toBe(
      `set(__qt_initially_configured_ffmpeg_dir "${LIST_DIR}/../../..")\n`,
    );
    expect(await textOf(FFMPEG_PRI)).toBe("QMAKE_INCDIR_FFMPEG = $$[QT_INSTALL_PREFIX]/include\n");
  });

  test("the programs and documentation a module installs are not packed", async () => {
    const hook = qtHook("qt-declarative");
    await build(hook, contextFor("qtdeclarative", "qt-declarative"), {
      "bin/qml": "",
      "doc/config/exampleurl-qtdeclarative.qdocconf": "",
      "lib/libQt6Qml.a": "",
      "libexec/qt-cmake-private": "",
      "qml/QtQuick/qmldir": "",
    });
    await packed(hook);
    expect(await exists("bin/qml")).toBe(false);
    expect(await exists("libexec/qt-cmake-private")).toBe(false);
    expect(await exists("doc/config/exampleurl-qtdeclarative.qdocconf")).toBe(false);
    expect(await exists("lib/libQt6Qml.a")).toBe(true);
    expect(await exists("qml/QtQuick/qmldir")).toBe(true);
  });

  test("qttranslations that installs no catalogue is refused", async () => {
    await expectRefusal(build(qtHook("qt-rest"), contextFor("qttranslations", "qt-rest"), {}), [
      "qttranslations",
      "translations/qtbase_de.qm",
    ]);
  });
});

describe("the qt-tools-base layer", () => {
  test("the host's files find the host's Qt and the prefix where the layer is unpacked", async () => {
    await build(qtToolsBaseHook(), contextFor("qtbase", "qt-tools-base"), {
      [`host/${EXTRA}`]: buildInternals(`${prefix}/host`, "/zp/work/qtbase/source"),
      "host/lib/QtCore.prl": `QMAKE_PRL_LIBS = -L"${prefix}/lib" -licuuc\n`,
      "host/lib/cmake/Qt6/qt.toolchain.cmake": `set(__qt_initial_c_compiler "${prefix}/toolchain/bin/clang")\n`,
      "host/mkspecs/modules/qt_lib_core_private.pri": `QMAKE_INCDIR_ICU = ${prefix}/include\n`,
    });
    const extra = await textOf(`host/${EXTRA}`);
    expect(extra).toContain(`set(qtbi_orig_prefix "${LIST_DIR}/../../..")`);
    expect(extra).toContain('set(QT_SOURCE_TREE "" CACHE PATH');
    expect(await textOf("host/lib/cmake/Qt6/qt.toolchain.cmake")).toBe(
      `set(__qt_initial_c_compiler "${LIST_DIR}/../../../../toolchain/bin/clang")\n`,
    );
    expect(await textOf("host/mkspecs/modules/qt_lib_core_private.pri")).toBe(
      "QMAKE_INCDIR_ICU = $$[QT_INSTALL_PREFIX]/../include\n",
    );
    expect(await textOf("host/lib/QtCore.prl")).toBe(
      'QMAKE_PRL_LIBS = -L"$$[QT_INSTALL_PREFIX]/../lib" -licuuc\n',
    );
  });

  test("qtbase's documentation and pkg-config files are not packed", async () => {
    const hook = qtToolsBaseHook();
    await build(hook, contextFor("qtbase", "qt-tools-base"), {
      "host/bin/moc": "",
      "host/doc/global/config.qdocconf": "",
      "host/lib/pkgconfig/Qt6Core.pc": "",
    });
    await packed(hook);
    expect(await exists("host/bin/moc")).toBe(true);
    expect(await exists("host/doc/global/config.qdocconf")).toBe(false);
    expect(await exists("host/lib/pkgconfig/Qt6Core.pc")).toBe(false);
  });
});

describe("the qt-tools-rest layer", () => {
  test("lconvert is packed, and the Linguist program, documentation and pkg-config files are not", async () => {
    const hook = qtToolsRestHook();
    await build(hook, contextFor("qttools", "qt-tools-rest"), {
      "host/bin/lconvert": "",
      "host/bin/linguist": "",
      "host/bin/lrelease": "",
      "host/bin/lupdate": "",
      "host/doc/global/config.qdocconf": "",
      "host/lib/pkgconfig/Qt6Linguist.pc": "",
    });
    await packed(hook);
    expect(await exists("host/bin/lconvert")).toBe(true);
    expect(await exists("host/bin/lrelease")).toBe(true);
    expect(await exists("host/bin/linguist")).toBe(false);
    expect(await exists("host/doc/global/config.qdocconf")).toBe(false);
    expect(await exists("host/lib/pkgconfig/Qt6Linguist.pc")).toBe(false);
  });

  test("qttools that installs no lconvert is refused", async () => {
    await expectRefusal(
      build(qtToolsRestHook(), contextFor("qttools", "qt-tools-rest"), { "host/bin/lrelease": "" }),
      ["qttools", "lconvert"],
    );
  });
});

describe("the qt-tools-rest layer's QML compilers", () => {
  test("the QML compilers of qtdeclarative are packed", async () => {
    const hook = qtToolsRestHook();
    await build(hook, contextFor("qtdeclarative", "qt-tools-rest"), {
      "host/bin/qmltc": "",
      "host/libexec/qmlcachegen": "",
    });
    await packed(hook);
    expect(await exists("host/libexec/qmlcachegen")).toBe(true);
    expect(await exists("host/bin/qmltc")).toBe(true);
  });

  test("qtdeclarative that installs no qmltc is refused", async () => {
    await expectRefusal(
      build(qtToolsRestHook(), contextFor("qtdeclarative", "qt-tools-rest"), {
        "host/libexec/qmlcachegen": "",
      }),
      ["qtdeclarative", "qmltc"],
    );
  });

  test("on Windows the QML compilers are found where Qt puts helper programs there", async () => {
    await build(qtToolsRestHook(), contextFor("qtdeclarative", "qt-tools-rest", WINDOWS), {
      "host/bin/qmlcachegen.exe": "",
      "host/bin/qmltc.exe": "",
    });
    expect(await exists("host/bin/qmltc.exe")).toBe(true);
  });

  test("on Windows qtdeclarative that installs no qmlcachegen is refused", async () => {
    await expectRefusal(
      build(qtToolsRestHook(), contextFor("qtdeclarative", "qt-tools-rest", WINDOWS), {
        "host/bin/qmltc.exe": "",
      }),
      ["qtdeclarative", "qmlcachegen"],
    );
  });

  test("the variant's qtdeclarative, which builds no tools, is not asked for them", async () => {
    await build(qtHook("qt-declarative"), contextFor("qtdeclarative", "qt-declarative"), {
      "lib/libQt6Qml.a": "",
    });
    expect(await exists("lib/libQt6Qml.a")).toBe(true);
  });
});

// `Prefix` is `host/`, so `QmlImports` names the `qml/` of the variant's Qt beside it.
const QML_CONF = "[Paths]\nPrefix=..\nQmlImports=../qml\n";

describe("the import path of the host's QML tools", () => {
  test("a qt.conf beside the host's tools names the variant's QML modules", async () => {
    const hook = qtToolsRestHook();
    await build(hook, contextFor("qtdeclarative", "qt-tools-rest"), {
      "host/bin/qmltc": "",
      "host/libexec/qmlcachegen": "",
    });
    await packed(hook);
    expect(await textOf("host/libexec/qt.conf")).toBe(QML_CONF);
    expect(await textOf("host/bin/qt.conf")).toBe(QML_CONF);
  });

  test("on Windows, where the host's tools are all in bin, so is the one qt.conf", async () => {
    const hook = qtToolsRestHook();
    await build(hook, contextFor("qtdeclarative", "qt-tools-rest", WINDOWS), {
      "host/bin/qmlcachegen.exe": "",
      "host/bin/qmltc.exe": "",
    });
    await packed(hook, WINDOWS);
    expect(await textOf("host/bin/qt.conf")).toBe(QML_CONF);
    expect(await exists("host/libexec/qt.conf")).toBe(false);
  });
});
