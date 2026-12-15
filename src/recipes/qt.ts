// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, Step } from "./common";
import { type Component, optionsFor } from "../pins";
import { RefusalError } from "../lib";
import type { Variant } from "../platform";
import { cmakeSteps } from "./cmake";
import { dirname } from "node:path/posix";

/**
 * Qt's modules, each a CMake project of its own, built into the prefix in this order: each finds
 * the modules before it there. qtwayland is built on Linux only.
 */
export const QT_MODULES = [
  "qtbase",
  "qtshadertools",
  "qtdeclarative",
  "qtsvg",
  "qtimageformats",
  "qtwayland",
  "qtmultimedia",
  "qtspeech",
  "qttranslations",
] as const;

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

/**
 * Builds one Qt module. In the layers of the host's Qt it installs into `<prefix>/host` and finds
 * the host's Qt there before the layers below; in the `qt` layer it installs into the prefix, which
 * holds no other Qt, and runs the host's tools.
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
  if (ctx.layer === "qt") {
    refuseUnlisted(ctx, QT_MODULES);
    return cmakeSteps(ctx, {
      install: ctx.prefix,
      optionsOf: (compiled) => qtOptions(ctx.component, compiled.variant, host),
      recipe: "qt",
      search: [ctx.prefix],
    });
  }
  throw new RefusalError(
    `\`${ctx.component.name}\` is built with Qt's recipe, which serves the qt-tools-base, qt-tools-rest and qt layers, not ${ctx.layer}`,
  );
};
