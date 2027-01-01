// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Os, PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { access, chmod, constants, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dirname, join } from "node:path/posix";
import { file, spawn } from "bun";
import type { BuildContext } from "../src/recipes";
import type { LayerName } from "../src/pins";
import { QT } from "./component-fixture";
import { contextOf } from "./recipe-support";
import process from "node:process";
import { qtHook } from "../src/layers/qt";
import { tmpdir } from "node:os";

const variantOn = (os: Os): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === os);
  if (!found) {
    throw new Error(`VARIANTS has no ${os} variant`);
  }
  return found;
};
const MACOS = variantOn("macos");
const WINDOWS = variantOn("windows");

const TARGET_QT_CONF = "[Paths]\nPrefix=..\nHostPrefix=../host\nHostData=..\n";
const EXECUTABLE = 0o755;

let root = "";
let prefix = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zp-qt-qmake-"));
  prefix = join(root, "prefix");
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const contextFor = (name: string, layer: LayerName, variant: Variant): BuildContext => {
  const component = Object.assign(globalThis.structuredClone(QT), { layers: [layer], name });
  return Object.assign(contextOf(variant, component), { layer, prefix });
};

/** One module of a layer of the variant's Qt, and the files its install writes. */
interface Module {
  readonly layer: "qt-base" | "qt-declarative";
  readonly name: string;
  readonly paths: readonly string[];
}

/** Builds one module of a layer of the variant's Qt for `variant`, and packs it. */
const packLayer = async ({ layer, name, paths }: Module, variant: Variant): Promise<void> => {
  const hook = qtHook(layer);
  const ctx = contextFor(name, layer, variant);
  await mkdir(prefix, { recursive: true });
  await hook.beforeComponent(ctx);
  await Promise.all(
    paths.map(async (path) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await file(join(prefix, path)).write("");
    }),
  );
  await hook.afterComponent(ctx);
  await hook.beforePack({ prefix, variant });
};

/** The qt-base layer's qtbase, which installs Qt's CMake wrappers in `bin/` but no qmake. */
const packQtBase = async (variant: Variant): Promise<void> => {
  const paths = ["bin/qt-cmake", "lib/libQt6Core.a"];
  await packLayer({ layer: "qt-base", name: "qtbase", paths }, variant);
};

const textOf = async (path: string): Promise<string> => {
  const text = await file(join(prefix, path)).text();
  return text;
};

const exists = async (path: string): Promise<boolean> => {
  const found = await file(join(prefix, path)).exists();
  return found;
};

/**
 * Moves the packed prefix elsewhere, as a consumer unpacks it, beside a host qmake that prints
 * its arguments, and returns where it now is.
 */
const moveWithHostQmake = async (): Promise<string> => {
  const unpacked = join(root, "elsewhere", "prefix");
  await mkdir(dirname(unpacked), { recursive: true });
  await rename(prefix, unpacked);
  const host = join(unpacked, "host/bin/qmake");
  await mkdir(dirname(host), { recursive: true });
  await file(host).write('#!/bin/sh\nfor arg in "$@"; do echo "$arg"; done\n');
  await chmod(host, EXECUTABLE);
  return unpacked;
};

/**
 * What a program prints and returns when run with an empty environment, as CXX-Qt runs qmake, or
 * with the one given.
 */
const runBare = async (
  cmd: readonly string[],
  options: Readonly<{ cwd?: string; env?: Readonly<Record<string, string>> }> = {},
): Promise<Readonly<{ code: number; err: string; out: string }>> => {
  const { cwd = ".", env = {} } = options;
  const child = spawn({ cmd: [...cmd], cwd, env, stderr: "pipe", stdout: "pipe" });
  const [out, err, code] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  return { code, err, out };
};

describe("the qt-base layer's qmake on macOS", () => {
  test("an executable script names no absolute path, beside target_qt.conf", async () => {
    await packQtBase(MACOS);
    expect(await textOf("bin/target_qt.conf")).toBe(TARGET_QT_CONF);
    expect(await exists("bin/qt-cmake")).toBe(false);
    expect(await exists("bin/qt.conf")).toBe(false);
    await access(join(prefix, "bin/qmake"), constants.X_OK);
    expect(await textOf("bin/qmake")).not.toContain(prefix);
  });

  // Windows has no POSIX shell to run the script.
  test.skipIf(process.platform === "win32")(
    "the script runs the host's qmake with target_qt.conf where it is, with no environment",
    async () => {
      await packQtBase(MACOS);
      const unpacked = await moveWithHostQmake();
      const run = await runBare([join(unpacked, "bin/qmake"), "-query", "QT_VERSION"]);
      expect(run).toEqual({
        code: 0,
        err: "",
        out: `-qtconf\n${unpacked}/bin/target_qt.conf\n-query\nQT_VERSION\n`,
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "a relative path finds the script's own directory, whatever CDPATH names",
    async () => {
      await packQtBase(MACOS);
      const unpacked = await realpath(await moveWithHostQmake());
      const other = join(root, "other");
      await mkdir(join(other, "bin"), { recursive: true });
      const run = await runBare(["/bin/sh", "bin/qmake"], {
        cwd: unpacked,
        env: { CDPATH: other },
      });
      expect(run).toEqual({ code: 0, err: "", out: `-qtconf\n${unpacked}/bin/target_qt.conf\n` });
    },
  );
});

/** The host's qmake the layers below hold, as the qt-tools-base layer unpacks it on Windows. */
const HOST_QMAKE_EXE = "host/bin/qmake.exe";
const HOST_QMAKE_BYTES = "MZ the host's qmake";

describe("the qt-base layer's qmake on Windows, and the other layers", () => {
  test("on Windows the host's qmake.exe is copied into bin beside qt.conf", async () => {
    await mkdir(dirname(join(prefix, HOST_QMAKE_EXE)), { recursive: true });
    await file(join(prefix, HOST_QMAKE_EXE)).write(HOST_QMAKE_BYTES);
    await packQtBase(WINDOWS);
    const hostDirs = "HostBinaries=bin\nHostLibraryExecutables=bin\nHostLibraries=lib\n";
    expect(await textOf("bin/qt.conf")).toBe(
      `${TARGET_QT_CONF}${hostDirs}`.replaceAll("\n", "\r\n"),
    );
    expect(await textOf("bin/qmake.exe")).toBe(HOST_QMAKE_BYTES);
    expect(await textOf(HOST_QMAKE_EXE)).toBe(HOST_QMAKE_BYTES);
    const absent = await Promise.all([
      exists("bin/qmake"),
      exists("bin/qmake.bat"),
      exists("bin/target_qt.conf"),
    ]);
    expect(absent).toEqual([false, false, false]);
  });

  test("on Windows a prefix without the host's qmake is refused, naming it", async () => {
    await expect(packQtBase(WINDOWS)).rejects.toThrow(
      /host's qmake is missing: .*host\/bin\/qmake\.exe/u,
    );
  });

  test("the other layers of the variant's Qt write no qmake", async () => {
    const paths = ["lib/libQt6Qml.a"];
    await packLayer({ layer: "qt-declarative", name: "qtdeclarative", paths }, MACOS);
    expect(await exists("bin/qmake")).toBe(false);
    expect(await exists("bin/target_qt.conf")).toBe(false);
  });
});
