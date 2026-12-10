// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Step, compiledOf, toolEnv } from "./common";
import { optionsFor } from "../pins";

/**
 * OpenSSL's own `Configure`, a Perl script that guesses the target and reads the compiler and
 * flags from the environment, then `make`. `install_dev` installs the libraries, headers and
 * package files alone, without programs or documentation.
 */
export const openssl = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "openssl");
  const env = toolEnv(ctx, compiled);
  const { source } = ctx;
  return [
    {
      cmd: [
        "perl",
        "./Configure",
        `--prefix=${ctx.prefix}`,
        "--libdir=lib",
        ...optionsFor(ctx.component, compiled.variant),
      ],
      cwd: source,
      env,
    },
    { cmd: ["make", `-j${String(ctx.jobs)}`], cwd: source, env },
    { cmd: ["make", "install_dev"], cwd: source, env },
  ];
};
