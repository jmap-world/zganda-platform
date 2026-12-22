// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  REPRODUCIBLE_LIBRARIAN,
  type Step,
  compiledOf,
  isWindows,
  toolEnv,
} from "./common";
import { MSYS2_BASH } from "./autotools";
import { WHOLE_PROGRAM } from "../msvc-flags";
import { optionsFor } from "../pins";

/**
 * Runs its arguments with MSVC's directory first on PATH: `configure` runs `cl.exe`, `lib.exe`
 * and, through its `mslink` wrapper, `link.exe` by name, and MSYS2's coreutils have a `link` of
 * their own. `cygpath` is MSYS2's own, by its full path: Git for Windows has one too, whose `/tmp`
 * is the Windows temporary directory, so for a directory under it Git's `cygpath` gives a `/tmp`
 * path that means another directory to MSYS2.
 */
const WINDOWS_SCRIPT = [
  "set -eu",
  'PATH="$(/usr/bin/cygpath -u "$MSVC_BIN"):/usr/bin:$PATH"',
  "export PATH",
  'exec "$@"',
].join("\n");

/**
 * The programs, named only off Windows. With `--toolchain=msvc`, FFmpeg's configure runs `cl.exe`
 * and `link.exe` by name, takes `dumpbin.exe -symbols` as nm, and for a Windows target sets
 * ranlib to `:`, whatever it is given; a path with spaces, as MSVC's are, would break its
 * scripts. The librarian is named by name too, without `/LTCG`, since the objects are compiled
 * without `WHOLE_PROGRAM` (`withoutWholeProgram`).
 *
 * Elsewhere the programs FFmpeg builds and runs during its build get the variant's compiler and
 * flags: the build machine is the machine the variant targets, and the flags name the linker the
 * toolchain has, which the system may not.
 */
const programs = ({ flags, toolchain, variant }: Compiled): string[] => {
  if (isWindows(variant)) {
    return [`--ar=lib.exe ${REPRODUCIBLE_LIBRARIAN}`];
  }
  return [
    `--cc=${toolchain.cc}`,
    `--cxx=${toolchain.cxx}`,
    `--ar=${toolchain.ar}`,
    `--ranlib=${toolchain.ranlib}`,
    `--nm=${toolchain.nm}`,
    `--host-cc=${toolchain.cc}`,
    `--host-cflags=${flags.cflags.join(" ")}`,
    `--host-ldflags=${flags.ldflags.join(" ")}`,
  ];
};

const compiledPerFile = (flags: readonly string[]): string[] =>
  flags.filter((flag) => flag !== WHOLE_PROGRAM);

/**
 * What FFmpeg is compiled with: the variant's flags, without `WHOLE_PROGRAM`. FFmpeg calls
 * functions of the components it was configured without from behind `if (CONFIG_X)` tests whose
 * value is 0, and relies on the compiler removing those calls. With `/GL`, MSVC removes them only
 * when the final link generates code, after link.exe has looked up every symbol, so the link of a
 * program stops on functions that were never built. The link flags keep `/LTCG`: configure's test
 * programs link the layers' other libraries, which are `/GL`.
 *
 * Configure adds `--extra-cflags` and `--extra-cxxflags` to the `CFLAGS` and `CXXFLAGS` of its
 * environment, so the options and the variables must both come from these flags.
 */
const withoutWholeProgram = (compiled: Compiled): Compiled => {
  const { flags, toolchain, variant } = compiled;
  const { cflags, cxxflags, env, ldflags, rustflags } = flags;
  return {
    flags: {
      cflags: compiledPerFile(cflags),
      cxxflags: compiledPerFile(cxxflags),
      env,
      ldflags,
      rustflags,
    },
    toolchain,
    variant,
  };
};

/**
 * The variables of a build: the variant's, and on Windows MSVC's directory and MSYS2 told to
 * rewrite no argument, which would turn `cl`'s `/GS` into a file name. Every path given is a
 * Windows path already.
 */
const envOf = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  const env = toolEnv(ctx, compiled);
  if (!isWindows(compiled.variant)) {
    return env;
  }
  return Object.assign(env, {
    MSVC_BIN: compiled.toolchain.root,
    MSYS2_ARG_CONV_EXCL: "*",
  });
};

/**
 * The option naming the directory of the layers' libraries. FFmpeg's configure hands its extra
 * linker flags to MSVC's linker as given, which takes only its own `-libpath:`; its tests fail
 * on the warning an unknown option gives.
 */
const libraryDir = ({ variant }: Compiled, prefix: string): string => {
  if (isWindows(variant)) {
    return `-libpath:${prefix}/lib`;
  }
  return `-L${prefix}/lib`;
};

/**
 * The option that tells configure the variant's flags use link-time optimisation, as
 * `--enable-lto=thin` for `-flto=thin`. The flags already carry it; configure needs to know so
 * that FFmpeg's inline assembly stops naming C symbols directly, which link-time optimisation may
 * rename or remove.
 */
const ltoOption = ({ flags }: Compiled): string[] =>
  flags.cflags
    .filter((flag) => flag.startsWith("-flto"))
    .map((flag) => flag.replace(/^-f/u, "--enable-"));

/** A command run directly on macOS, and through MSYS2's shell on Windows. */
const commandOf = (compiled: Compiled, cmd: readonly string[]): string[] => {
  if (!isWindows(compiled.variant)) {
    return [...cmd];
  }
  return [MSYS2_BASH, "-c", WINDOWS_SCRIPT, "configure", ...cmd];
};

/**
 * A hand-written `configure` in FFmpeg's style, which takes its programs from its options and its
 * flags from both its options and the environment, then `make`, in the source tree. The include
 * and library directories of the layers below come before the variant's flags in the options:
 * `configure` finds the libraries it tests for there.
 */
export const configure = (ctx: BuildContext): Step[] => {
  const compiled = withoutWholeProgram(compiledOf(ctx, "configure"));
  const { flags, variant } = compiled;
  const env = envOf(ctx, compiled);
  const { prefix, source } = ctx;
  const include = `-I${prefix}/include`;
  const step = (cmd: readonly string[]): Step => ({
    cmd: commandOf(compiled, cmd),
    cwd: source,
    env,
  });
  return [
    Object.assign(
      step([
        "sh",
        "./configure",
        `--prefix=${prefix}`,
        ...programs(compiled),
        `--extra-cflags=${[include, ...flags.cflags].join(" ")}`,
        `--extra-cxxflags=${[include, ...flags.cxxflags].join(" ")}`,
        `--extra-ldflags=${[libraryDir(compiled, prefix), ...flags.ldflags].join(" ")}`,
        ...ltoOption(compiled),
        ...optionsFor(ctx.component, variant),
      ]),
      { log: `${source}/ffbuild/config.log` },
    ),
    step(["make", `-j${String(ctx.jobs)}`]),
    step(["make", "install"]),
  ];
};
