// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant, variantById } from "../src/platform";
import { RefusalError, run } from "../src/lib";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clangConfig, rewriteRsp } from "../src/layers/qtpdf";
import { contextOf, flagsOf } from "./recipe-support";
import { mkdtemp, rm } from "node:fs/promises";
import { qt, qtPdfBuild, qtPdfBuildWith } from "../src/recipes/qt";
import { LLVM_TOOLCHAIN } from "./qtpdf-support";
import { QT } from "./component-fixture";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { runtimeLibrariesIn } from "../src/checks/c-runtime";
import { tmpdir } from "node:os";

const MAC = variantById("macos-arm64-release-apple-m1");
const LINUX = variantById("linux-x64-release-x86-64-v3");
const LINUX_ASAN = variantById("linux-x64-asan");
const WINDOWS = variantById("windows-x64-release-x86-64-v3");

const XCODE_BIN =
  "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin";
const fakeXcrun = (name: string): string => `${XCODE_BIN}/${name}`;
const onMacos = qtPdfBuildWith(fakeXcrun);

describe("qtPdfBuild", () => {
  test("on macOS, it names Xcode's compilers, in the toolchain and the environment", () => {
    const built = onMacos(MAC, flagsOf(MAC), LLVM_TOOLCHAIN);
    expect(built.toolchain.cc).toBe(`${XCODE_BIN}/clang`);
    expect(built.toolchain.cxx).toBe(`${XCODE_BIN}/clang++`);
    expect(built.flags.env).toMatchObject({
      CC: `${XCODE_BIN}/clang`,
      CXX: `${XCODE_BIN}/clang++`,
    });
  });

  test("on macOS, the flags lose LLVM's bitcode and libLTO, and name none of LLVM's files", () => {
    const { cflags, cxxflags, ldflags } = onMacos(MAC, flagsOf(MAC), LLVM_TOOLCHAIN).flags;
    for (const flag of [...cflags, ...cxxflags, ...ldflags]) {
      expect(flag).not.toBe("-flto=thin");
      expect(flag).not.toContain("-lto_library");
      expect(flag).not.toContain(LLVM_TOOLCHAIN.root);
    }
  });

  test("on macOS, the processor and the hardening flags stay", () => {
    const { cflags, cxxflags } = onMacos(MAC, flagsOf(MAC), LLVM_TOOLCHAIN).flags;
    for (const kept of ["-mcpu=apple-m1", "-fstack-protector-strong", "-D_FORTIFY_SOURCE=3"]) {
      expect(cflags).toContain(kept);
    }
    expect(cflags).toContain("-mbranch-protection=standard");
    expect(cxxflags).toContain("-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST");
  });

  test("on macOS, the programs the checks use stay the toolchain layer's", () => {
    const { toolchain } = onMacos(MAC, flagsOf(MAC), LLVM_TOOLCHAIN);
    expect(toolchain.readobj).toBe(LLVM_TOOLCHAIN.readobj);
    expect(toolchain.nm).toBe(LLVM_TOOLCHAIN.nm);
  });
});

describe("qtPdfBuild with the real xcrun, and off macOS", () => {
  test.skipIf(process.platform !== "darwin")(
    "on macOS, the compilers are AppleClang, as xcrun finds it",
    async () => {
      const built = qtPdfBuild(MAC, flagsOf(MAC), LLVM_TOOLCHAIN);
      const found = await run(["xcrun", "--find", "clang++"]);
      expect(built.toolchain.cxx).toBe(found.trim());
      expect(await run([built.toolchain.cxx, "--version"])).toContain("Apple clang");
    },
  );

  test.each([
    [LINUX.id, LINUX],
    [WINDOWS.id, WINDOWS],
  ] as const)("for %s it changes nothing", (_id, target) => {
    const flags = flagsOf(target);
    const built = onMacos(target, flags, LLVM_TOOLCHAIN);
    expect(built.flags).toEqual(flags);
    expect(built.toolchain).toEqual(LLVM_TOOLCHAIN);
  });
});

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

const isLinuxX64 = (variant: Variant): boolean => {
  const { arch, os } = PLATFORMS[variant.platform];
  return os === "linux" && arch === "x64";
};

const casesOf = (variants: readonly Variant[]): (readonly [string, Variant])[] =>
  variants.map((variant) => [variant.id, variant] as const);

describe("Qt's recipe for QtPdf", () => {
  test.each(casesOf(VARIANTS.filter((variant) => isLinuxX64(variant))))(
    "for %s, nasm marks libjpeg-turbo's objects for IBT and SHSTK",
    (_id, variant) => {
      for (const options of nasmOptionsOf(variant)) {
        expect(options).toContain("-D__CET__");
        expect(options).toContain("--reproducible");
      }
    },
  );

  test.each(casesOf(VARIANTS.filter((variant) => !isLinuxX64(variant))))(
    "for %s, nasm is given no control-flow define",
    (_id, variant) => {
      for (const options of nasmOptionsOf(variant)) {
        expect(options).toEqual(["--reproducible"]);
      }
    },
  );
});

const PAIR_START = "--start-no-unused-arguments";
const PAIR_END = "--end-no-unused-arguments";
const NEXT = 1;

/** The options of a clang configuration file between the no-unused-arguments pair. */
const insidePair = (text: string): string[] => {
  const words = text.split(/\s+/u).filter((word) => word !== "");
  const start = words.indexOf(PAIR_START);
  const end = words.indexOf(PAIR_END);
  expect(end).toBeGreaterThan(start);
  return words.slice(start + NEXT, end);
};

describe("clangConfig", () => {
  test("holds the libc++ link flags between the no-unused-arguments pair", () => {
    const inside = insidePair(clangConfig(flagsOf(LINUX)));
    for (const flag of ["-stdlib=libc++", "-fuse-ld=lld", "-static-libstdc++", "-lc++abi"]) {
      expect(inside).toContain(flag);
    }
  });

  test("leaves the variant's compile flags to Chromium's compile lines", () => {
    const words = clangConfig(flagsOf(LINUX)).split(/\s+/u);
    for (const flag of ["-march=x86-64-v3", "-fcf-protection=full", "-O2", "-D_FORTIFY_SOURCE=3"]) {
      expect(words).not.toContain(flag);
    }
  });

  test("in an ASan variant, leaves the sanitizers out, so that gn is built without them", () => {
    const words = clangConfig(flagsOf(LINUX_ASAN)).split(/\s+/u);
    expect(words).toContain("-stdlib=libc++");
    expect(words.filter((word) => word.startsWith("-fsanitize"))).toEqual([]);
  });

  test("refuses flags that are not a Linux variant's", () => {
    expect(() => clangConfig(flagsOf(MAC))).toThrow(RefusalError);
  });
});

describe("rewriteRsp", () => {
  const BUILD = "/w/build/qtpdf";
  const RSP = `${BUILD}/src/pdf/Release/x86_64`;
  const LINKED = `@${RSP}/QtPdf_ldir.rsp @${RSP}/QtPdf_libs.rsp`;

  test("a CMake package names the response files in its own directory", () => {
    const line = `  INTERFACE_LINK_LIBRARIES "Qt6::Gui;$<LINK_ONLY:-Wl,--no-fatal-warnings ${LINKED} -Wl,--no-fatal-warnings>"`;
    const done = rewriteRsp(line, BUILD, "cmake");
    expect(done).toContain(`@\${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/QtPdf_ldir.rsp`);
    expect(done).toContain(`@\${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/QtPdf_libs.rsp`);
    expect(done).not.toContain("/w/build");
  });

  test("a qmake library file names them through Qt's prefix", () => {
    const line = `QMAKE_PRL_LIBS = -Wl,--no-fatal-warnings ${LINKED} $$[QT_INSTALL_LIBS]/libQt6Gui.a`;
    const done = rewriteRsp(line, BUILD, "prl");
    expect(done).toContain("@$$[QT_INSTALL_PREFIX]/lib/cmake/Qt6Pdf/rsp/QtPdf_ldir.rsp");
    expect(done).toContain("@$$[QT_INSTALL_PREFIX]/lib/cmake/Qt6Pdf/rsp/QtPdf_libs.rsp");
    expect(done).toContain("$$[QT_INSTALL_LIBS]/libQt6Gui.a");
    expect(done).not.toContain("/w/build");
  });

  test("a response file outside the build tree is left as it is", () => {
    const text = "QMAKE_PRL_LIBS = @/elsewhere/QtPdf_libs.rsp\n";
    expect(rewriteRsp(text, BUILD, "prl")).toBe(text);
  });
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
