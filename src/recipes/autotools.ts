// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Step, compiledOf, toolEnv } from "./common";
import { optionsFor } from "../pins";

/**
 * Configures static libraries in the source tree, where every autotools package can be built,
 * then makes and installs them. The programs and flags come from the environment.
 */
export const autotools = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "autotools");
  const env = toolEnv(ctx, compiled);
  const { source } = ctx;
  return [
    {
      cmd: [
        "./configure",
        `--prefix=${ctx.prefix}`,
        "--enable-static",
        "--disable-shared",
        ...optionsFor(ctx.component, compiled.variant),
      ],
      cwd: source,
      env,
    },
    { cmd: ["make", `-j${String(ctx.jobs)}`], cwd: source, env },
    { cmd: ["make", "install"], cwd: source, env },
  ];
};
