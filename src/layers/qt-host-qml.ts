// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { HOST_DIR } from "../recipes/qt";
import type { Os } from "../platform";
import { file } from "bun";
import { join } from "node:path/posix";

/**
 * Where the host's QML tools find QML modules by default. Without an import path on the command
 * line, qmlcachegen, qmltc, qmllint and qmlimportscanner read the directory that QtCore gives as
 * `QmlImportsPath`. In a static Qt with no `qt.conf` that is `qml/` beside the program, which does
 * not exist. CXX-Qt runs qmlcachegen so, with an empty environment and no option to add a path:
 * no import is then found, and every binding that uses an imported type stays bytecode. A
 * `qt.conf` beside the tools names the `qml/` of the variant's Qt, which holds the modules of Qt
 * and of KDE that a program links. Qt's CMake functions pass `--bare` and every import path, so
 * the file changes nothing in a CMake build.
 *
 * The host's qmake reads the file too, by qtbase's patch 0004, and then gives the variant's
 * directory as `QT_INSTALL_QML`; its other directories stay those of the host's Qt.
 */

/** `Prefix`, `host/`, is relative to the file's directory, and `QmlImports` to `Prefix`. */
const QT_CONF = ["[Paths]", "Prefix=..", "QmlImports=../qml"];

/** The directories of `host/` that hold Qt's tools: on Windows Qt keeps its helpers in `bin`. */
const TOOL_DIRS: Readonly<Record<Os, readonly string[]>> = {
  macos: ["bin", "libexec"],
  windows: ["bin"],
};

/** Writes the `qt.conf` beside the host's tools. */
export const writeHostQmlPath = async (prefix: string, os: Os): Promise<void> => {
  await Promise.all(
    TOOL_DIRS[os].map(async (dir) => {
      await file(join(prefix, HOST_DIR, dir, "qt.conf")).write(`${QT_CONF.join("\n")}\n`);
    }),
  );
};
