// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Variant, variantById } from "../src/platform";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clangConfig, qtPdfHook } from "../src/layers/qtpdf";
import { contextOf, flagsOf } from "./recipe-support";
import { dirname, join } from "node:path/posix";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { BuildContext } from "../src/recipes";
import { LLVM_TOOLCHAIN } from "./qtpdf-support";
import type { LayerHook } from "../src/layers/index";
import { QT } from "./component-fixture";
import type { Toolchain } from "../src/flags";
import { expectRefusal } from "./pins-support";
import { file } from "bun";
import { tmpdir } from "node:os";

const MAC = variantById("macos-arm64-release-apple-m1");
const LINUX = variantById("linux-x64-release-x86-64-v3");
const WINDOWS = variantById("windows-x64-release-x86-64-v3");

/** The test's prefix, with a toolchain layer whose compilers live in it. */
let root = "";
let prefix = "";
let toolchain: Toolchain = LLVM_TOOLCHAIN;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zp-qtpdf-hook-"));
  prefix = join(root, "prefix");
  const bin = join(prefix, "toolchain", "bin");
  await mkdir(bin, { recursive: true });
  toolchain = Object.assign(globalThis.structuredClone(LLVM_TOOLCHAIN), {
    cc: join(bin, "clang"),
    cxx: join(bin, "clang++"),
    root: join(prefix, "toolchain"),
  });
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A `configure.cmake` that defines two system library features, as Qt WebEngine's does. */
const CONFIGURE = [
  'qt_feature("qtpdf-build" PUBLIC',
  ")",
  'qt_feature("webengine-system-zlib" PRIVATE',
  ")",
  'qt_feature("webengine-system-glib" PRIVATE',
  ")",
  "",
].join("\n");

const write = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await file(path).write(text);
};

const QTWEBENGINE = Object.assign(globalThis.structuredClone(QT), {
  layers: ["qtpdf"],
  name: "qtwebengine",
  options: ["-DFEATURE_webengine_system_zlib=OFF"],
  optionsBy: {
    linux: ["-DFEATURE_webengine_system_glib=ON"],
    macos: ["-DFEATURE_webengine_system_glib=OFF"],
    windows: ["-DFEATURE_webengine_system_glib=OFF"],
  },
});

/** The context of Qt WebEngine's build for `target`, with its source's `configure.cmake`. */
const contextFor = async (
  target: Variant,
  configure: string = CONFIGURE,
): Promise<BuildContext> => {
  const ctx = Object.assign(contextOf(target, QTWEBENGINE), {
    build: join(root, "build"),
    layer: "qtpdf" as const,
    prefix,
    source: join(root, "source"),
    toolchain,
  });
  await write(join(ctx.source, "configure.cmake"), configure);
  await mkdir(ctx.build, { recursive: true });
  return ctx;
};

/** The three hooks of one build of the layer. */
const hooks = (): Required<
  Pick<LayerHook, "afterComponent" | "beforeComponent" | "beforePack">
> => {
  const { afterComponent, beforeComponent, beforePack } = qtPdfHook();
  if (!afterComponent || !beforeComponent || !beforePack) {
    throw new Error("the qtpdf layer lacks a hook");
  }
  return { afterComponent, beforeComponent, beforePack };
};

const configsOf = (): { cxx: ReturnType<typeof file>; cc: ReturnType<typeof file> } => ({
  cc: file(join(dirname(toolchain.cc), "clang.cfg")),
  cxx: file(join(dirname(toolchain.cxx), "clang++.cfg")),
});

describe("clang's configuration", () => {
  test("on Linux, clang reads it while QtPdf builds", async () => {
    const ctx = await contextFor(LINUX);
    await hooks().beforeComponent(ctx);
    const { cc, cxx } = configsOf();
    expect(await cxx.text()).toBe(clangConfig(flagsOf(LINUX)));
    expect(await cc.text()).toBe(clangConfig(flagsOf(LINUX)));
  });

  test("on Linux, it is deleted before the layer is packed", async () => {
    const step = hooks();
    const ctx = await contextFor(LINUX);
    await step.beforeComponent(ctx);
    await step.afterComponent(ctx);
    await step.beforePack({ flags: flagsOf(LINUX), prefix, toolchain, variant: LINUX });
    const { cc, cxx } = configsOf();
    expect(await cxx.exists()).toBe(false);
    expect(await cc.exists()).toBe(false);
  });

  test.each([
    [MAC.id, MAC],
    [WINDOWS.id, WINDOWS],
  ] as const)("for %s, none is written", async (_id, target) => {
    const ctx = await contextFor(target);
    await hooks().beforeComponent(ctx);
    expect(await configsOf().cxx.exists()).toBe(false);
  });
});

describe("the system library features", () => {
  test("a Qt WebEngine that defines one the pin does not set is refused", async () => {
    const extra = 'qt_feature("webengine-system-libavif" PRIVATE\n)\n';
    const ctx = await contextFor(LINUX, `${CONFIGURE}${extra}`);
    await expectRefusal(hooks().beforeComponent(ctx), ["-DFEATURE_webengine_system_libavif=OFF"]);
  });
});

/** Installs what the Linux build installs that names the build tree's response files. */
const installRspUsers = async (rspDir: string): Promise<{ targets: string; prl: string }> => {
  await write(join(rspDir, "QtPdf_libs.rsp"), " -latomic");
  await write(join(rspDir, "QtPdf_ldir.rsp"), "");
  const linked = `@${rspDir}/QtPdf_ldir.rsp @${rspDir}/QtPdf_libs.rsp`;
  const targets = join(prefix, "lib", "cmake", "Qt6Pdf", "Qt6PdfTargets.cmake");
  const prl = join(prefix, "lib", "libQt6Pdf.prl");
  await write(targets, `  INTERFACE_LINK_LIBRARIES "$<LINK_ONLY:${linked}>"\n`);
  await write(prl, `QMAKE_PRL_LIBS = ${linked}\n`);
  return { prl, targets };
};

/** Checks that the response files are kept, and named where they are kept. */
const expectKept = async (
  built: Readonly<{ prl: string; targets: string }>,
  build: string,
): Promise<void> => {
  const kept = join(prefix, "lib", "cmake", "Qt6Pdf", "rsp");
  expect(await file(join(kept, "QtPdf_libs.rsp")).text()).toBe(" -latomic");
  expect(await file(join(kept, "QtPdf_ldir.rsp")).exists()).toBe(true);
  const targets = await file(built.targets).text();
  expect(targets).toContain(`@\${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/QtPdf_libs.rsp`);
  expect(targets).not.toContain(build);
  expect(await file(built.prl).text()).not.toContain(build);
};

describe("the response files", () => {
  test("are kept beside QtPdf's package and named there", async () => {
    const step = hooks();
    const ctx = await contextFor(LINUX);
    await step.beforeComponent(ctx);
    const built = await installRspUsers(join(ctx.build, "src/pdf/Release/x86_64"));
    await step.afterComponent(ctx);
    await expectKept(built, ctx.build);
  });
});

const runtimeDirective = (runtime: string): string => `/FAILIFMISMATCH:"RuntimeLibrary=${runtime}"`;

describe("the C runtime on Windows", () => {
  test("a QtPdf whose objects use another C runtime than /MT is refused", async () => {
    const step = hooks();
    const ctx = await contextFor(WINDOWS);
    await step.beforeComponent(ctx);
    const directives = ["MT_StaticRelease", "MD_DynamicRelease"].map((name) =>
      runtimeDirective(name),
    );
    await write(join(prefix, "lib", "Qt6Pdf.lib"), directives.join(" "));
    await expectRefusal(step.afterComponent(ctx), ["lib/Qt6Pdf.lib", "MD_DynamicRelease"]);
  });

  test("a QtPdf built with /MT throughout is accepted", async () => {
    const step = hooks();
    const ctx = await contextFor(WINDOWS);
    await step.beforeComponent(ctx);
    await write(join(prefix, "lib", "Qt6Pdf.lib"), runtimeDirective("MT_StaticRelease"));
    await step.afterComponent(ctx);
    expect(await file(join(prefix, "lib", "Qt6Pdf.lib")).exists()).toBe(true);
  });
});
