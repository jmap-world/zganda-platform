// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Step, compiledOf, isWindows, toolEnv } from "./common";
import type { Variant } from "../platform";
import { optionsFor } from "../pins";

/** Meson picks an MSVC runtime of its own unless told not to; the flags' `/MT` decides alone. */
const windowsOptions = (variant: Variant): string[] => {
  if (!isWindows(variant)) {
    return [];
  }
  return ["-Db_vscrt=none"];
};

/**
 * Sets up a static build that adds no flags of its own (`plain`), so that the variant's flags in
 * the environment are the only ones. Libraries go to `lib`, not to a multiarch directory, and a
 * subproject is never downloaded: everything a build uses is pinned.
 */
export const meson = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "meson");
  const env = toolEnv(ctx, compiled);
  const { build, source } = ctx;
  return [
    {
      cmd: [
        "meson",
        "setup",
        build,
        source,
        `--prefix=${ctx.prefix}`,
        "--libdir=lib",
        "--default-library=static",
        "--buildtype=plain",
        "-Db_pie=true",
        "--wrap-mode=nodownload",
        `--cmake-prefix-path=${ctx.prefix}`,
        ...windowsOptions(compiled.variant),
        ...optionsFor(ctx.component, compiled.variant),
      ],
      cwd: build,
      env,
    },
    { cmd: ["meson", "compile", "-C", build, "-j", String(ctx.jobs)], cwd: build, env },
    { cmd: ["meson", "install", "-C", build], cwd: build, env },
  ];
};
