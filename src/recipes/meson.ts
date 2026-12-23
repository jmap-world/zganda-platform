// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  LIBRARIAN,
  type Step,
  compiledOf,
  isWindows,
  toolEnv,
} from "./common";
import { PLATFORMS, type Variant } from "../platform";
import { URL, fileURLToPath } from "node:url";
import { gasPreprocessorScript, msys2Program } from "../tool-checks";
import { BUILD_PATHS } from "../build-paths";
import { mesonFence } from "../host-fence";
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

/** The script that writes a Meson native file, by this module's own place. */
const NATIVE_WRITER = fileURLToPath(new URL("../meson-native.ts", import.meta.url));
const GASPP = "gas-preprocessor.pl";

/** Steps that run before `meson setup`, and the options they give it. */
interface SetupInputs {
  readonly steps: Step[];
  readonly options: string[];
}

/**
 * On Windows on Arm, gas-preprocessor translates GNU arm64 assembly, as dav1d's, for `armasm64`.
 * Meson finds the script on PATH and would run it with the `perl` its first line names, found on
 * PATH; the steps' PATH holds no Perl, so a native file the first step writes gives Meson the
 * pinned MSYS2's Perl and the script, each by path.
 */
const gasppInputs = (ctx: BuildContext, compiled: Compiled, env: Step["env"]): SetupInputs => {
  if (compiled.variant.platform !== "windows-arm64") {
    return { options: [], steps: [] };
  }
  const { tools } = BUILD_PATHS.windows;
  const native = `${ctx.build}/${GASPP}.ini`;
  const command = [msys2Program(tools, "perl"), gasPreprocessorScript(tools)];
  return {
    options: ["--native-file", native],
    steps: [
      { cmd: [process.execPath, NATIVE_WRITER, native, GASPP, ...command], cwd: ctx.build, env },
    ],
  };
};

/**
 * On Windows, MSVC's linker by its path, and its librarian with the options every archive needs.
 * Meson looks for `link` on PATH, where Git's and MSYS2's coreutils `link` may come before MSVC's,
 * and refuses to go on with either. It gives `lib` no reproducible option of its own, and has no
 * setting for a static library's options, but splits `AR` at its spaces into a program and its
 * arguments, which it puts first on every command that writes an archive. The quotes keep a path
 * that holds a space whole.
 */
const msvcEnv = ({ toolchain, variant }: Compiled): Record<string, string> => {
  if (!isWindows(variant)) {
    return {};
  }
  const link = `${toolchain.root}/link.exe`;
  return { AR: `"${toolchain.ar}" ${LIBRARIAN[variant.kind]}`, CC_LD: link, CXX_LD: link };
};

/**
 * Sets up a static build that adds no flags of its own (`plain`), so that the variant's flags in
 * the environment are the only ones. Libraries go to `lib`, not to a multiarch directory, and a
 * subproject is never downloaded: everything a build uses is pinned.
 */
export const meson = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "meson");
  const env = Object.assign(toolEnv(ctx, compiled), msvcEnv(compiled));
  const { build, source } = ctx;
  const gaspp = gasppInputs(ctx, compiled, env);
  return [
    ...gaspp.steps,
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
        ...gaspp.options,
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
