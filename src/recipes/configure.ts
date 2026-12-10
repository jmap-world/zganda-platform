// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  type Step,
  compiledOf,
  isWindows,
  toolEnv,
} from "./common";
import { optionsFor } from "../pins";

/**
 * The archive indexer and symbol lister, named only off Windows. With `--toolchain=msvc`, FFmpeg's
 * configure takes `dumpbin.exe -symbols` as nm itself, and for a Windows target sets ranlib to
 * `:`, whatever it is given.
 */
const unixPrograms = ({ toolchain, variant }: Compiled): string[] => {
  if (isWindows(variant)) {
    return [];
  }
  return [`--ranlib=${toolchain.ranlib}`, `--nm=${toolchain.nm}`];
};

/**
 * A hand-written `configure` in FFmpeg's style, which reads its programs and flags from its
 * options rather than from the environment, then `make`.
 */
export const configure = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "configure");
  const { flags, toolchain, variant } = compiled;
  const env = toolEnv(ctx, compiled);
  const { source } = ctx;
  return [
    {
      cmd: [
        "./configure",
        `--prefix=${ctx.prefix}`,
        `--cc=${toolchain.cc}`,
        `--cxx=${toolchain.cxx}`,
        `--ar=${toolchain.ar}`,
        ...unixPrograms(compiled),
        `--extra-cflags=${flags.cflags.join(" ")}`,
        `--extra-cxxflags=${flags.cxxflags.join(" ")}`,
        `--extra-ldflags=${flags.ldflags.join(" ")}`,
        ...optionsFor(ctx.component, variant),
      ],
      cwd: source,
      env,
    },
    { cmd: ["make", `-j${String(ctx.jobs)}`], cwd: source, env },
    { cmd: ["make", "install"], cwd: source, env },
  ];
};
