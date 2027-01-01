// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { chmod, copyFile, mkdir } from "node:fs/promises";
import { HOST_DIR } from "../recipes/qt";
import type { Os } from "../platform";
import { RefusalError } from "../lib";
import { file } from "bun";
import { join } from "node:path/posix";

/**
 * The qmake of the variant's Qt. The variant's Qt is built with `QT_HOST_PATH` on the machine it
 * runs on, so Qt builds no qmake for it, and writes the wrapper it gives a cross-built Qt only
 * when CMake is cross-compiling. Tools that ask qmake where Qt is, such as CXX-Qt's build, would
 * find no Qt. On macOS the layer writes the same pair Qt writes for a cross-built Qt:
 * `target_qt.conf`, which tells the host's qmake where the variant's Qt is, and a shell wrapper
 * that runs the host's qmake with it. On Windows it copies the host's `qmake.exe` into `bin/`
 * and writes the same paths, with the host's directories, as `bin/qt.conf`. qtbase's patch 0004
 * makes qmake read a `qt.conf` from its own directory before the one a static relocatable qmake
 * embeds. A batch
 * wrapper cannot be used there: CXX-Qt runs qmake with an empty environment, and cmd.exe on
 * Windows on Arm runs no batch file at all when `SystemRoot` is not set. Every path is relative
 * to `bin/`, and qmake resolves a relative prefix against the directory of the file that names
 * it, so the prefix can be unpacked anywhere. The shell wrapper uses no variable but its own
 * path and runs no program by name, so it too works with an empty environment. It empties
 * `CDPATH` for its `cd`, which would otherwise search the directories named there for a relative
 * path and print the one it found.
 */

const BIN = "bin";
const EXECUTABLE = 0o755;

/**
 * The paths qmake reports, relative to `bin/`, the directory of the file that holds them.
 * `HostData` is relative to `HostPrefix`, and names the variant's `mkspecs/` parent as Qt's own
 * file does. Every other directory is Qt's default, as the layers build it. No mkspec is named:
 * the host's Qt is built on the same machine with the same compiler, so the host qmake's own
 * mkspec is the one Qt detects for the variant. On Windows the Qt programs of the KDE layer in
 * `bin/` read the same file as their `qt.conf`: it moves their Qt prefix from `bin/`, where a
 * static Qt program puts it by default, to the prefix that holds the layers' Qt; the host paths
 * are read by qmake alone.
 */
const TARGET_QT_CONF = ["[Paths]", "Prefix=..", `HostPrefix=../${HOST_DIR}`, "HostData=.."];

/**
 * The host's directories, relative to `HostPrefix`, which `bin/qt.conf` on Windows names too.
 * qmake takes a host directory that its file does not name from QtCore's own paths, which find
 * the prefix from qmake's directory: for the host's qmake in `host/bin/` that is the host's Qt,
 * but for the copy in `bin/` it would be the variant's, where moc and the other tools are not.
 * On Windows Qt keeps its helper programs in `bin/` too.
 */
const WINDOWS_HOST_DIRS = ["HostBinaries=bin", "HostLibraryExecutables=bin", "HostLibraries=lib"];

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
  'dir=$(CDPATH= cd "$dir" && pwd) || exit',
  `exec "$dir/../${HOST_DIR}/bin/qmake" -qtconf "$dir/target_qt.conf" "$@"`,
];

/** Lines joined as a file of the system writes them, ending with a line break. */
const textOf = (lines: readonly string[], os: Os): string => {
  let end = "\n";
  if (os === "windows") {
    end = "\r\n";
  }
  return `${lines.join(end)}${end}`;
};

/**
 * Copies the host's `qmake.exe`, which the host's Qt in the layers below holds, into `bin/`,
 * beside `qt.conf`. The host's Qt is static too, so the copy needs no library of it beside it.
 */
const copyHostQmake = async (prefix: string, bin: string): Promise<void> => {
  const host = join(prefix, HOST_DIR, BIN, "qmake.exe");
  if (!(await file(host).exists())) {
    throw new RefusalError(`the host's qmake is missing: ${host}`);
  }
  await copyFile(host, join(bin, "qmake.exe"));
};

/**
 * Writes the variant's qmake: `bin/target_qt.conf` and the shell wrapper `bin/qmake`, or on
 * Windows `bin/qt.conf` and a copy of the host's qmake, `bin/qmake.exe`.
 */
export const writeQmake = async (prefix: string, os: Os): Promise<void> => {
  const bin = join(prefix, BIN);
  await mkdir(bin, { recursive: true });
  if (os === "windows") {
    await file(join(bin, "qt.conf")).write(textOf([...TARGET_QT_CONF, ...WINDOWS_HOST_DIRS], os));
    await copyHostQmake(prefix, bin);
    return;
  }
  await file(join(bin, "target_qt.conf")).write(textOf(TARGET_QT_CONF, os));
  const wrapper = join(bin, "qmake");
  await file(wrapper).write(textOf(SHELL_WRAPPER, os));
  await chmod(wrapper, EXECUTABLE);
};
