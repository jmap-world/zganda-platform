// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { chmod, mkdir } from "node:fs/promises";
import { HOST_DIR } from "../recipes/qt";
import type { Os } from "../platform";
import { file } from "bun";
import { join } from "node:path/posix";

/**
 * The qmake of the variant's Qt. The variant's Qt is built with `QT_HOST_PATH` on the machine it
 * runs on, so Qt builds no qmake for it, and writes the wrapper it gives a cross-built Qt only
 * when CMake is cross-compiling. Tools that ask qmake where Qt is, such as CXX-Qt's build, would
 * find no Qt. The layer writes the same pair Qt writes for a cross-built Qt: `target_qt.conf`,
 * which tells the host's qmake where the variant's Qt is, and a wrapper that runs the host's
 * qmake with it. Both name the host's Qt relative to the wrapper, so the prefix can be unpacked
 * anywhere. CXX-Qt runs qmake with an empty environment, so the wrappers use no variable but
 * their own path and run no program by name.
 */

const BIN = "bin";
const EXECUTABLE = 0o755;

/**
 * The paths qmake reports, relative to `bin/`. `HostData` is relative to `HostPrefix`, and names
 * the variant's `mkspecs/` parent as Qt's own file does. Every other directory is Qt's default,
 * as the layers build it. No mkspec is named: the host's Qt is built on the same machine with the
 * same compiler, so the host qmake's own mkspec is the one Qt detects for the variant.
 */
const TARGET_QT_CONF = ["[Paths]", "Prefix=..", `HostPrefix=../${HOST_DIR}`, "HostData=.."];

/**
 * The shell wrapper. `$0` holds the path the script was run by; the directory is made absolute
 * with built-in commands alone, since with no environment `PATH` may not name `dirname`.
 */
const SHELL_WRAPPER = [
  "#!/bin/sh",
  "case $0 in",
  `*/*) dir=\${0%/*} ;;`,
  "*) dir=. ;;",
  "esac",
  'dir=$(cd "$dir" && pwd) || exit',
  `exec "$dir/../${HOST_DIR}/bin/qmake" -qtconf "$dir/target_qt.conf" "$@"`,
];

/**
 * The batch wrapper. `%~dp0` is the batch file's own directory, with a trailing backslash, which
 * cmd.exe expands without reading the environment; the host's qmake is named with its suffix so
 * that neither `PATH` nor `PATHEXT` is searched.
 */
const BATCH_WRAPPER = [
  "@echo off",
  `"%~dp0..\\${HOST_DIR}\\bin\\qmake.exe" -qtconf "%~dp0target_qt.conf" %*`,
];

/** Lines joined as a file of the system writes them, ending with a line break. */
const textOf = (lines: readonly string[], os: Os): string => {
  let end = "\n";
  if (os === "windows") {
    end = "\r\n";
  }
  return `${lines.join(end)}${end}`;
};

/** Writes `bin/target_qt.conf` and the wrapper, `bin/qmake` or on Windows `bin/qmake.bat`. */
export const writeQmake = async (prefix: string, os: Os): Promise<void> => {
  const bin = join(prefix, BIN);
  await mkdir(bin, { recursive: true });
  await file(join(bin, "target_qt.conf")).write(textOf(TARGET_QT_CONF, os));
  if (os === "windows") {
    await file(join(bin, "qmake.bat")).write(textOf(BATCH_WRAPPER, os));
    return;
  }
  const wrapper = join(bin, "qmake");
  await file(wrapper).write(textOf(SHELL_WRAPPER, os));
  await chmod(wrapper, EXECUTABLE);
};
