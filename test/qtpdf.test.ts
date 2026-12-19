// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Component, LayerName } from "../src/pins";
import { TOOLCHAIN, contextOf } from "./recipe-support";
import { VARIANTS, type Variant, variantById } from "../src/platform";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { QT } from "./component-fixture";
import { file } from "bun";
import { join } from "node:path/posix";
import { qt } from "../src/recipes/qt";
import { runtimeLibrariesIn } from "../src/checks/c-runtime";
import { tmpdir } from "node:os";

const MAC = variantById("macos-arm64-release-apple-m1");

/** The options nasm reads from `NASMENV` in each step of QtPdf's build for a variant. */
const nasmOptionsOf = (variant: Variant): string[][] => {
  const component = Object.assign(globalThis.structuredClone(QT), {
    layers: ["qtpdf"],
    name: "qtwebengine",
  });
  return qt(contextOf(variant, component)).map((step) =>
    (step.env["NASMENV"] ?? "").split(" ").filter((word) => word !== ""),
  );
};

const casesOf = (variants: readonly Variant[]): (readonly [string, Variant])[] =>
  variants.map((variant) => [variant.id, variant] as const);

/** A Qt module of the variant's Qt, built from the fixture component in the given layer. */
const qtModule = (name: string, layer: LayerName): Component =>
  Object.assign(globalThis.structuredClone(QT), { layers: [layer], name });

/** The compiler, archiver and flag options of the CMake configure step of a Qt module. */
const compiledWith = (variant: Variant, component: Component): string[] => {
  const [configure] = qt(contextOf(variant, component));
  if (!configure) {
    throw new Error(`no configure step for ${component.name}`);
  }
  return configure.cmd.filter((arg) =>
    /^-DCMAKE_(?:[A-Z]+_COMPILER|AR|RANLIB|[A-Z_]*FLAGS)=/u.test(arg),
  );
};

describe("QtPdf's compilers and flags", () => {
  test.each(casesOf(VARIANTS))("for %s, they are those of every other Qt module", (_id, target) => {
    const qtpdf = compiledWith(target, qtModule("qtwebengine", "qtpdf"));
    expect(qtpdf).toContain(`-DCMAKE_C_COMPILER=${TOOLCHAIN.cc}`);
    expect(qtpdf).toEqual(compiledWith(target, qtModule("qtbase", "qt-base")));
  });

  test("on macOS, they are the toolchain layer's clang, with ThinLTO and its libLTO", () => {
    const qtpdf = compiledWith(MAC, qtModule("qtwebengine", "qtpdf"));
    expect(qtpdf).toContain(`-DCMAKE_CXX_COMPILER=${TOOLCHAIN.cxx}`);
    expect(qtpdf.find((arg) => arg.startsWith("-DCMAKE_CXX_FLAGS="))).toContain("-flto=thin");
    expect(qtpdf.find((arg) => arg.startsWith("-DCMAKE_EXE_LINKER_FLAGS="))).toContain(
      `-Wl,-lto_library,${TOOLCHAIN.root}/lib/libLTO.dylib`,
    );
  });
});

describe("Qt's recipe for QtPdf", () => {
  test.each(casesOf(VARIANTS))(
    "for %s, nasm is given only its reproducible option",
    (_id, variant) => {
      for (const options of nasmOptionsOf(variant)) {
        expect(options).toEqual(["--reproducible"]);
      }
    },
  );
});

const MIB = 1_048_576;
const HALF = 2;
/** Read sizes a reader may use; a directive is placed across the end of each. */
const BOUNDARIES = [MIB, HALF * MIB, HALF * HALF * MIB] as const;
const RUNTIMES = ["MT_StaticRelease", "MD_DynamicRelease", "MTd_StaticDebug"] as const;

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zp-qtpdf-crt-"));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

const directive = (runtime: string): string => `/FAILIFMISMATCH:"RuntimeLibrary=${runtime}"`;

describe("runtimeLibrariesIn", () => {
  test("finds each C runtime a small library's objects ask for, once, in order", async () => {
    const [release, , debug] = RUNTIMES;
    const path = join(dir, "small.lib");
    const text = [release, debug, release].map((runtime) => `\u0000${directive(runtime)}`);
    await file(path).write(text.join(""));
    expect(await runtimeLibrariesIn(path)).toEqual([release, debug]);
  });

  test("reads the C runtime library every object names, C objects included", async () => {
    const path = join(dir, "c.lib");
    const directives = ['/DEFAULTLIB:"LIBCMT" /DEFAULTLIB:"OLDNAMES"', "/DEFAULTLIB:msvcrtd.lib"];
    await file(path).write(directives.join("\u0000"));
    expect(await runtimeLibrariesIn(path)).toEqual(["MT_StaticRelease", "MDd_DynamicDebug"]);
  });

  test("finds a directive wherever it lies in a large library", async () => {
    const bytes = new Uint8Array(Math.max(...BOUNDARIES) + MIB);
    const encoder = new globalThis.TextEncoder();
    for (const [index, boundary] of BOUNDARIES.entries()) {
      const text = encoder.encode(directive(RUNTIMES[index] ?? ""));
      bytes.set(text, boundary - Math.floor(text.length / HALF));
    }
    const path = join(dir, "large.lib");
    await file(path).write(bytes);
    expect(await runtimeLibrariesIn(path)).toEqual([...RUNTIMES]);
  });
});
