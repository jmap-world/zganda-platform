// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type PruneRules, trackInstalls } from "./prune";
import { relocatePc, spellingsOf } from "./base-relocate";
import type { BuildContext } from "../recipes";
import type { LayerHook } from "./index";
import { RefusalError } from "../lib";
import { checkFfmpegConfig } from "../checks/ffmpeg";
import { file } from "bun";
import { join } from "node:path/posix";

/**
 * The media layer's work around its recipes: the image codecs and FFmpeg install their libraries,
 * headers and package files, and documentation that no option leaves out, which is deleted.
 * FFmpeg's configuration is checked to decode only, from its build tree, before anything of it is
 * packed. The package files are made to find the prefix from where the layer is unpacked.
 */

/** The libraries FFmpeg builds, each with its headers, archive and pkg-config file. */
const FFMPEG_LIBRARIES: readonly string[] = [
  "avcodec",
  "avformat",
  "avutil",
  "swresample",
  "swscale",
];

/**
 * The files of each component the layer keeps. FFmpeg installs example programs' sources and
 * data files beside its libraries; only these are kept. Its archives are `libavcodec.a`, and
 * `avcodec.lib` with MSVC, so they are named by the start of their names.
 */
export const MEDIA_KEPT: Readonly<Record<string, readonly string[]>> = {
  ffmpeg: FFMPEG_LIBRARIES.flatMap((name) => [
    `include/lib${name}/`,
    `lib/lib${name}.`,
    `lib/${name}.`,
    `lib/pkgconfig/lib${name}.pc`,
  ]),
};

/** What no other component ships: documentation, which not every project can leave out. */
const MEDIA_UNSHIPPED: readonly string[] = ["share/doc/", "share/info/", "share/man/"];

const MEDIA_RULES: PruneRules = {
  buildOnly: [],
  kept: MEDIA_KEPT,
  layer: "media",
  unpacked: {},
  unshipped: MEDIA_UNSHIPPED,
};

/** The file kinds whose text `relocateText` rewrites. */
export type RelocatedKind = "cmake" | "pc" | "pri";

const NONE = 0;
const CMAKE_PREFIX = `\${CMAKE_CURRENT_LIST_DIR}/../../..`;
const QT_PREFIX = "$$[QT_INSTALL_PREFIX]";
const UP = "/..";

/**
 * What one spelling of the prefix is found as in a CMake or qmake file, and what replaces it, for
 * a file whose own prefix is `above` directories below the build's.
 */
const replacementsOf = (
  kind: "cmake" | "pri",
  spelling: string,
  above: number,
): (readonly [string, string])[] => {
  const up = UP.repeat(above);
  if (kind === "cmake") {
    return [
      [`"${spelling}"`, `"${CMAKE_PREFIX}${up}"`],
      [`"${spelling}/`, `"${CMAKE_PREFIX}${up}/`],
    ];
  }
  return [[`${spelling}/`, `${QT_PREFIX}${up}/`]];
};

/** The build's prefix, as seen from a package installed `above` directories below it. */
export interface PrefixAbove {
  readonly prefix: string;
  readonly above: number;
}

const placeOf = (where: string | PrefixAbove): PrefixAbove => {
  if (typeof where === "string") {
    return { above: NONE, prefix: where };
  }
  return where;
};

/**
 * Text with the build's prefix replaced by a path relative to the file, so that the file finds the
 * prefix wherever the layer is unpacked. Each spelling of the prefix a tool writes is replaced:
 * on Windows the drive letter in either case and MSYS2's `/d/...`.
 * - `cmake`: the quoted prefix, alone or at the start of a quoted path, becomes the directory three
 *   levels above the file, which is where a package file in `lib/cmake/<package>/` finds the
 *   prefix;
 * - `pc`: every occurrence becomes `${pcfiledir}/../..`, which pkg-config expands;
 * - `pri`: the prefix followed by a slash becomes qmake's `$$[QT_INSTALL_PREFIX]/`, for files of a
 *   Qt built into the same prefix.
 * A CMake or qmake file of a package installed `above` directories below the prefix, such as the
 * host's Qt in `host/`, reaches the prefix that many directories further up.
 */
export const relocateText = (
  text: string,
  kind: RelocatedKind,
  where: string | PrefixAbove,
): string => {
  const { above, prefix } = placeOf(where);
  if (kind === "pc") {
    return relocatePc(text, prefix);
  }
  let done = text;
  for (const spelling of spellingsOf(prefix)) {
    for (const [from, to] of replacementsOf(kind, spelling, above)) {
      done = done.replaceAll(from, () => to);
    }
  }
  return done;
};

/**
 * Refuses an FFmpeg build tree whose configuration breaks the rules of a decode-only build.
 * FFmpeg is configured and built in its source tree, where `configure` writes both headers.
 */
const checkFfmpeg = async (ctx: BuildContext): Promise<void> => {
  const [configH, componentsH] = await Promise.all([
    file(join(ctx.source, "config.h")).text(),
    file(join(ctx.source, "config_components.h")).text(),
  ]);
  const found = checkFfmpegConfig(configH, componentsH, ctx.component.enable ?? {});
  if (found.length > NONE) {
    throw new RefusalError(`FFmpeg is not configured to decode only:\n- ${found.join("\n- ")}`);
  }
};

/** The hooks of one build of the media layer, with the state that build keeps. */
export const mediaHook = (): LayerHook => {
  const tracker = trackInstalls(MEDIA_RULES);
  return {
    afterComponent: async (ctx): Promise<void> => {
      if (ctx.component.name === "ffmpeg") {
        await checkFfmpeg(ctx);
      }
      await tracker.afterComponent(ctx);
    },
    beforeComponent: tracker.beforeComponent,
    beforePack: async (ctx): Promise<void> => {
      await tracker.beforePack(ctx.prefix);
    },
  };
};
