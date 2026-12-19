// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type Variant } from "../platform";
import { filesIn, qtHook } from "./qt";
import type { BuildContext } from "../recipes";
import type { LayerHook } from "./index";
import { RefusalError } from "../lib";
import { file } from "bun";
import { join } from "node:path/posix";
import { optionsFor } from "../pins";
import { refuseOtherRuntimes } from "../checks/c-runtime";

/**
 * The `qtpdf` layer's work around Qt's recipe, beyond what every layer of the variant's Qt does.
 *
 * - Every `webengine_system_*` feature of the source must be set by the pin, so that no library
 *   of the build machine replaces Chromium's bundled copy.
 * - On Windows, the C runtime every object of QtPdf's libraries asks for is checked to be the
 *   static one, which the rest of the variant uses: Chromium's code chooses its runtime itself.
 */

const NONE = 0;

/** The text each match of a global pattern captured in its group `name`, in order. */
const captured = (pattern: Readonly<RegExp>, text: string, name: string): string[] => {
  const search = new RegExp(pattern.source, pattern.flags);
  const found: string[] = [];
  for (let match = search.exec(text); match; match = search.exec(text)) {
    const { [name]: value = "" } = match.groups ?? {};
    found.push(value);
  }
  return found;
};

/** A `webengine_system_*` feature that a `configure.cmake` defines. */
const SYSTEM_FEATURE = /qt_feature\("webengine-system-(?<name>[a-z0-9-]+)"/gu;

const systemOption = (name: string): string =>
  `-DFEATURE_webengine_system_${name.replaceAll("-", "_")}`;

/**
 * The option of each `webengine_system_*` feature of Qt WebEngine's `configure.cmake` that
 * `options` leaves unset. An unset feature would take whatever library the build machine has, in
 * place of Chromium's bundled copy.
 */
const unsetSystemFeatures = (configure: string, options: readonly string[]): string[] =>
  captured(SYSTEM_FEATURE, configure, "name")
    .map((name) => systemOption(name))
    .filter((option) => !options.some((given) => given.startsWith(`${option}=`)));

/** Refuses a source that defines a system library feature the pin leaves unset. */
const refuseUnsetFeatures = async (ctx: BuildContext): Promise<void> => {
  const { variant } = ctx;
  if (!variant) {
    throw new RefusalError("the qtpdf layer is built for a variant");
  }
  const configure = await file(join(ctx.source, "configure.cmake")).text();
  const unset = unsetSystemFeatures(configure, optionsFor(ctx.component, variant));
  if (unset.length > NONE) {
    const wanted = unset.map((option) => `${option}=OFF`).join(", ");
    throw new RefusalError(
      `Qt WebEngine ${ctx.component.version} defines system library features its pin does not set: add ${wanted} to its options`,
    );
  }
};

const isWindows = (variant?: Variant): boolean => {
  if (!variant) {
    return false;
  }
  return PLATFORMS[variant.platform].os === "windows";
};

/** The hooks of one build of the `qtpdf` layer, around those of every layer of the variant's Qt. */
export const qtPdfHook = (): LayerHook => {
  const qt = qtHook("qtpdf");
  let before: Readonly<Set<string>> = new Set();
  return {
    afterComponent: async (ctx): Promise<void> => {
      if (isWindows(ctx.variant)) {
        const now = await filesIn(ctx.prefix);
        await refuseOtherRuntimes(
          ctx.prefix,
          [...now].filter((path) => !before.has(path)),
        );
      }
      await qt.afterComponent(ctx);
    },
    beforeComponent: async (ctx): Promise<void> => {
      await refuseUnsetFeatures(ctx);
      before = await filesIn(ctx.prefix);
      await qt.beforeComponent(ctx);
    },
    beforePack: async (ctx): Promise<void> => {
      await qt.beforePack(ctx);
    },
  };
};
