// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Compiled, NASM_OPTIONS, type Step, pkgConfigPath } from "./common";
import { type Component, type LayerName, optionsFor } from "../pins";
import { PLATFORMS, type Variant } from "../platform";
import { CONTROL_FLOW } from "../clang-flags";
import { RefusalError } from "../lib";
import { cmakeSteps } from "./cmake";
import { dirname } from "node:path/posix";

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
