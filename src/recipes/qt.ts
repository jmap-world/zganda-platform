// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  type FlagsView,
  NASM_OPTIONS,
  type Step,
  pkgConfigPath,
} from "./common";
import { type Component, type LayerName, optionsFor } from "../pins";
import { PLATFORMS, type Variant } from "../platform";
import { CONTROL_FLOW } from "../clang-flags";
import { RefusalError } from "../lib";
import type { Toolchain } from "../flags";
import { cmakeSteps } from "./cmake";
import { dirname } from "node:path/posix";
import { spawnSync } from "bun";

/**
 * The modules of the variant's Qt, by layer, each a CMake project of its own, built into the
 * prefix in this order: each finds the modules before it there, in its own layer or a layer
 * below. qtwayland is built on Linux only. Qt WebEngine's source, in the `qtpdf` layer, builds
 * QtPdf with the rest of WebEngine off.
 */
export const QT_MODULES = {
  "qt-base": ["qtbase", "qtshadertools"],
  "qt-declarative": ["qtdeclarative"],
  "qt-rest": ["qtsvg", "qtimageformats", "qtwayland", "qtmultimedia", "qtspeech", "qttranslations"],
  qtpdf: ["qtwebengine"],
} as const;

/**
 * The modules of the host's Qt, by layer: what Qt's build tools and the translation tools are
 * built from. They run on the build machine, and only while building. The second layer finds
 * the first's modules in `host/`, where both install.
 */
export const QT_TOOLS_MODULES = {
  "qt-tools-base": ["qtbase", "qtshadertools"],
  "qt-tools-rest": ["qtdeclarative", "qttools"],
} as const;

/** The directory of the prefix the host's Qt installs into, apart from the variant's Qt. */
export const HOST_DIR = "host";

/**
 * A module's options for the variant's Qt: its own, then what depends on where the host's Qt is,
 * and last the host's Qt itself, whose tools the build runs.
 * - Qt Multimedia finds FFmpeg in the prefix that holds the host's Qt.
 * - qttranslations builds only when it finds Qt's Linguist package, which the variant's Qt does
 *   not build. The host's has it, and the catalogues it compiles are the same on every platform.
 */
export const qtOptions = (entry: Component, variant: Variant, hostPrefix: string): string[] => {
  const options = optionsFor(entry, variant);
  if (entry.name === "qtmultimedia") {
    options.push(`-DFFMPEG_DIR=${dirname(hostPrefix)}`);
  }
  if (entry.name === "qttranslations") {
    options.push(`-DQt6Linguist_DIR=${hostPrefix}/lib/cmake/Qt6Linguist`);
  }
  return [...options, `-DQT_HOST_PATH=${hostPrefix}`];
};

const refuseUnlisted = (ctx: BuildContext, modules: readonly string[]): void => {
  if (!modules.includes(ctx.component.name)) {
    throw new RefusalError(
      `\`${ctx.component.name}\` is not one of the ${ctx.layer} layer's Qt modules, ${modules.join(", ")}`,
    );
  }
};

const SUCCESS = 0;

/** The path of one of the selected Xcode's programs, as `xcrun` finds it. */
const xcrunFind = (name: string): string => {
  const found = spawnSync(["xcrun", "--find", name], { stderr: "inherit", stdout: "pipe" });
  const path = found.stdout.toString().trim();
  if (found.exitCode !== SUCCESS || path === "") {
    throw new RefusalError(
      `xcrun cannot find \`${name}\`: select the pinned Xcode with xcode-select -s`,
    );
  }
  return path;
};

/** Whether a flag stays when AppleClang compiles: not one of LLVM's ThinLTO bitcode. */
const isForAppleClang = (flag: string): boolean =>
  flag !== "-flto=thin" && !flag.includes("-lto_library,");

const forAppleClang = (flags: readonly string[]): string[] =>
  flags.filter((flag) => isForAppleClang(flag));

/** The flags and compilers a layer of a variant is built with. */
export interface CompiledWith {
  readonly flags: FlagsView;
  readonly toolchain: Toolchain;
}

/** `qtPdfBuild`, with the way it finds a program of the selected Xcode. */
export const qtPdfBuildWith =
  (find: (name: string) => string) =>
  (built: Variant, given: FlagsView, toolchain: Toolchain): CompiledWith => {
    if (PLATFORMS[built.platform].os !== "macos") {
      return { flags: given, toolchain };
    }
    const cc = find("clang");
    const cxx = find("clang++");
    return {
      flags: {
        cflags: forAppleClang(given.cflags),
        cxxflags: forAppleClang(given.cxxflags),
        env: Object.assign(globalThis.structuredClone(given.env), { CC: cc, CXX: cxx }),
        ldflags: forAppleClang(given.ldflags),
        rustflags: forAppleClang(given.rustflags),
      },
      toolchain: Object.assign(globalThis.structuredClone(toolchain), { cc, cxx }),
    };
  };

/**
 * The flags and compilers QtPdf is built with. QtPdf's configure accepts only AppleClang on
 * macOS, so there Xcode's `clang` and `clang++`, as `xcrun` finds them, replace LLVM's, and the
 * flags lose ThinLTO and the toolchain layer's libLTO: AppleClang's bitcode is not the pinned
 * LLVM's, so QtPdf's archives hold ordinary objects. The rest of the variant's flags, hardening
 * included, stay, and reach Chromium's objects as they do on Linux, through the CMake flags Qt
 * passes to gn's toolchains; the SDK's libc++ is the one compiled against, as in every macOS
 * layer, and LLVM's own C++ headers are never searched. Elsewhere QtPdf is built like every
 * other layer.
 */
export const qtPdfBuild = qtPdfBuildWith(xcrunFind);

/** The flags and compilers a layer is built with: QtPdf's own, and every other's as given. */
export const compiledFor = (
  layer: LayerName,
  built: Variant,
  given: CompiledWith,
): CompiledWith => {
  if (layer === "qtpdf") {
    return qtPdfBuild(built, given.flags, given.toolchain);
  }
  return given;
};

const isVariantQt = (layer: LayerName): layer is keyof typeof QT_MODULES => layer in QT_MODULES;

/**
 * The options nasm is given in QtPdf's build. With `__CET__` defined, the NASM sources of
 * Chromium's libjpeg-turbo start their SIMD functions with `ENDBR64` and give each ELF object the
 * GNU property note that marks it IBT and SHSTK. libjpeg-turbo's own CMake build defines it for
 * x86-64 ELF whenever the C compiler has `-fcf-protection` on, but Chromium's gn build of its copy
 * never does. Without it these objects carry no note, and no program that links QtPdf on x64
 * Linux keeps IBT or shadow stacks.
 */
const nasmOptionsFor = ({ flags, variant }: Compiled): string => {
  const isElf = PLATFORMS[variant.platform].os === "linux";
  if (isElf && flags.cflags.includes(CONTROL_FLOW.x64)) {
    return `${NASM_OPTIONS} -D__CET__`;
  }
  return NASM_OPTIONS;
};

/**
 * What QtPdf's build needs in its environment: gn asks pkg-config for Chromium's system
 * libraries itself, not through CMake, so pkg-config is told where the layers below keep their
 * files. The other modules find them through CMake's prefix path. Chromium builds its own nasm,
 * which reads `NASMENV` as every nasm does.
 */
const gnEnv = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  if (ctx.layer !== "qtpdf") {
    return {};
  }
  return { NASMENV: nasmOptionsFor(compiled), PKG_CONFIG_PATH: pkgConfigPath(ctx, compiled) };
};

/**
 * Builds one Qt module. In the layers of the host's Qt it installs into `<prefix>/host` and finds
 * the host's Qt there before the layers below; in the layers of the variant's Qt, QtPdf's
 * included, it installs into the prefix, which holds no other Qt, and runs the host's tools.
 */
export const qt = (ctx: BuildContext): Step[] => {
  const host = `${ctx.prefix}/${HOST_DIR}`;
  if (ctx.layer === "qt-tools-base" || ctx.layer === "qt-tools-rest") {
    refuseUnlisted(ctx, QT_TOOLS_MODULES[ctx.layer]);
    return cmakeSteps(ctx, {
      install: host,
      optionsOf: (compiled) => optionsFor(ctx.component, compiled.variant),
      recipe: "qt",
      search: [host, ctx.prefix],
    });
  }
  if (isVariantQt(ctx.layer)) {
    refuseUnlisted(ctx, QT_MODULES[ctx.layer]);
    return cmakeSteps(ctx, {
      envOf: (compiled) => gnEnv(ctx, compiled),
      install: ctx.prefix,
      optionsOf: (compiled) => qtOptions(ctx.component, compiled.variant, host),
      recipe: "qt",
      search: [ctx.prefix],
    });
  }
  throw new RefusalError(
    `\`${ctx.component.name}\` is built with Qt's recipe, which serves the layers of the host's and the variant's Qt, not ${ctx.layer}`,
  );
};
