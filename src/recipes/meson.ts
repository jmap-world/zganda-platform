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
import { PLATFORMS, type Variant } from "../platform";
import { URL, fileURLToPath } from "node:url";
import { mesonFence } from "../homebrew-fence";
import { optionsFor } from "../pins";
import process from "node:process";

/** Meson picks an MSVC runtime of its own unless told not to; the flags' `/MT` decides alone. */
const windowsOptions = (variant: Variant): string[] => {
  if (!isWindows(variant)) {
    return [];
  }
  return ["-Db_vscrt=none"];
};

/** The renaming script, by this module's own place: the steps run in the build directory. */
const RENAMER = fileURLToPath(new URL("../meson-names.ts", import.meta.url));

/**
 * On Windows, a step that renames each static library the project installed from `libfoo.a` to
 * `foo.lib`, the name its pkg-config file's `-lfoo` gives MSVC's linker. Meson's own naming scheme
 * leaves static libraries as `libfoo.a`.
 */
const renameSteps = (ctx: BuildContext, compiled: Compiled, env: Step["env"]): Step[] => {
  if (!isWindows(compiled.variant)) {
    return [];
  }
  return [{ cmd: [process.execPath, RENAMER, ctx.build], cwd: ctx.build, env }];
};

/**
 * On Windows, MSVC's linker by its path. Meson looks for `link` on PATH, where Git's and MSYS2's
 * coreutils `link` may come before MSVC's, and refuses to go on with either.
 */
const linkerEnv = ({ toolchain, variant }: Compiled): Record<string, string> => {
  if (!isWindows(variant)) {
    return {};
  }
  const link = `${toolchain.root}/link.exe`;
  return { CC_LD: link, CXX_LD: link };
};

/**
 * Sets up a static build that adds no flags of its own (`plain`), so that the variant's flags in
 * the environment are the only ones. Libraries go to `lib`, not to a multiarch directory, and a
 * subproject is never downloaded: everything a build uses is pinned.
 */
export const meson = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "meson");
  const env = Object.assign(toolEnv(ctx, compiled), linkerEnv(compiled));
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
        ...mesonFence(PLATFORMS[compiled.variant.platform].os),
        ...windowsOptions(compiled.variant),
        ...optionsFor(ctx.component, compiled.variant),
      ],
      cwd: build,
      env,
    },
    { cmd: ["meson", "compile", "-C", build, "-j", String(ctx.jobs)], cwd: build, env },
    { cmd: ["meson", "install", "-C", build], cwd: build, env },
    ...renameSteps(ctx, compiled, env),
  ];
};
