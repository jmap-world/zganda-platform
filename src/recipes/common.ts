// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Component, LayerName } from "../pins";
import type { Flags, Toolchain } from "../flags";
import { type Kind, type Os, PLATFORMS, type Variant } from "../platform";
import { RefusalError } from "../lib";
import { pkgConfigFence } from "../host-fence";

/** `Flags`, as a build reads it: nothing may change the variant's flags on the way. */
export type FlagsView = { readonly [Key in keyof Flags]: Readonly<Flags[Key]> };

/**
 * What a recipe builds one component from. `variant`, `flags` and `toolchain` are absent exactly
 * when the layer is built once for every platform. `toolchain.cc` and `toolchain.cxx` are absolute
 * paths into the toolchain layer in `prefix`; hooks find the compilers there.
 */
export interface BuildContext {
  /** The layer being built, which decides where some components install. */
  readonly layer: LayerName;
  readonly variant?: Variant;
  readonly component: Component;
  /** The unpacked and patched source tree. */
  readonly source: string;
  /** An empty directory for the build tree. */
  readonly build: string;
  /** Where the layers below are, and where the component installs. */
  readonly prefix: string;
  readonly flags?: FlagsView;
  readonly toolchain?: Toolchain;
  readonly jobs: number;
  /** The download cache, which holds every source of the layer, checked against its pin. */
  readonly cache: string;
  /** The repository's checkout, which holds `pins/` and the patches. */
  readonly repoRoot: string;
  /** Seconds since 1970, the time tools write into their outputs instead of the clock's. */
  readonly epoch: number;
  /**
   * The Python of mise.toml, by absolute path, which a macOS or Windows CMake build is told to
   * run.
   */
  readonly python?: string;
}

/** One command of a build, run directly and not through a shell, with variables added. */
export interface Step {
  readonly cmd: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** A log the command writes the cause of its failure to, rather than to its output. */
  readonly log?: string;
}

/** The commands that build and install one component. Pure: it runs nothing. */
export type Recipe = (ctx: BuildContext) => Step[];

/** A context of a layer built for a variant, which every compiling recipe needs. */
export interface Compiled {
  readonly variant: Variant;
  readonly flags: FlagsView;
  readonly toolchain: Toolchain;
}

/** The variant, flags and toolchain of a context, or a refusal naming the recipe. */
export const compiledOf = (ctx: BuildContext, recipe: string): Compiled => {
  const { flags, toolchain, variant } = ctx;
  if (!flags || !toolchain || !variant) {
    throw new RefusalError(
      `the ${recipe} recipe compiles, but \`${ctx.component.name}\` is in a layer built for every platform: move it to a layer built per variant`,
    );
  }
  return { flags, toolchain, variant };
};

/** `lib.exe` writes no time stamps with `/Brepro`. */
export const REPRODUCIBLE_LIBRARIAN = "/Brepro";

/** `lib.exe` archives `/GL` objects only with `/LTCG`. */
export const LIBRARIAN: Readonly<Record<Kind, string>> = {
  debug: REPRODUCIBLE_LIBRARIAN,
  release: `/LTCG ${REPRODUCIBLE_LIBRARIAN}`,
};

export const isWindows = (variant: Variant): boolean =>
  PLATFORMS[variant.platform].os === "windows";

/** What separates the directories of a search path such as `PKG_CONFIG_PATH`. */
const PATH_SEPARATOR: Readonly<Record<Os, string>> = { macos: ":", windows: ";" };

/**
 * The options every compiling recipe gives nasm through `NASMENV`, which nasm reads before its
 * command line however a build runs it. Without `--reproducible` nasm writes the time into each
 * Windows object file it assembles.
 */
export const NASM_OPTIONS = "--reproducible";

/** The pkg-config directories of the layers below, searched before the system's. */
export const pkgConfigPath = (ctx: BuildContext, { variant }: Pick<Compiled, "variant">): string =>
  [`${ctx.prefix}/lib/pkgconfig`, `${ctx.prefix}/share/pkgconfig`].join(
    PATH_SEPARATOR[PLATFORMS[variant.platform].os],
  );

/**
 * The variables every step of a compiling recipe has: the variant's, the fixed time, nasm's, and
 * on macOS the pkg-config directories of the layers below in place of the system's.
 */
export const baseEnv = (ctx: BuildContext, compiled: Compiled): Record<string, string> =>
  Object.assign(
    Object.fromEntries([
      ...Object.entries(compiled.flags.env),
      ["SOURCE_DATE_EPOCH", String(ctx.epoch)],
      ["NASMENV", NASM_OPTIONS],
    ]),
    pkgConfigFence(PLATFORMS[compiled.variant.platform].os, pkgConfigPath(ctx, compiled)),
  );

/**
 * The variables that tools which read the environment take their programs and flags from, and
 * the pkg-config directories of the layers below.
 */
export const toolEnv = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  const { flags, toolchain } = compiled;
  return Object.assign(baseEnv(ctx, compiled), {
    AR: toolchain.ar,
    CC: toolchain.cc,
    CFLAGS: flags.cflags.join(" "),
    CXX: toolchain.cxx,
    CXXFLAGS: flags.cxxflags.join(" "),
    LDFLAGS: flags.ldflags.join(" "),
    PKG_CONFIG_PATH: pkgConfigPath(ctx, compiled),
    RANLIB: toolchain.ranlib,
  });
};
