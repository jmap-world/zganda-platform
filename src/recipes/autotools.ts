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
import { BUILD_PATHS } from "../build-paths";
import { PLATFORMS } from "../platform";
import { join } from "node:path/posix";
import { msys2Root } from "../tool-installs";
import { optionsFor } from "../pins";

/** MSYS2's shell, which runs `configure` and `make` on Windows, under the fixed tools root. */
export const MSYS2_BASH = `${msys2Root(BUILD_PATHS.windows.tools)}/usr/bin/bash.exe`;

/** The GNU name of each Windows architecture, for `--host`. */
const WINDOWS_HOST = { arm64: "aarch64-w64-mingw32", x64: "x86_64-w64-mingw32" } as const;

/**
 * Runs its arguments with MSVC as the compiler, through automake's `compile` and `ar-lib`
 * wrappers, which translate the Unix options a `configure` script and libtool pass into `cl`'s and
 * `lib`'s. A package keeps them in `build-aux`, or in its parent's when it is one directory of a
 * larger source, or at its top. MSVC's directory comes first on PATH: `cl` runs the first
 * `link.exe` it finds, and MSYS2's coreutils have a `link` of their own. `cygpath` is MSYS2's own,
 * by its full path: the inherited PATH holds Git for Windows' too, whose `/tmp` is the Windows
 * temporary directory, so for a directory under it, as the job's MSVC is, Git's `cygpath` gives a
 * `/tmp` path that means another directory to MSYS2. `ar-lib` passes on only
 * the few `lib` options it knows, and `/Brepro` is not one of them, so the librarian's options go
 * inside the program's quoted name; `lib` reads no environment variable.
 */
const WINDOWS_SCRIPT = [
  "set -eu",
  "top=$(pwd)",
  'wrapper() { for dir in build-aux ../build-aux .; do if [ -f "$top/$dir/$1" ]; then echo "$top/$dir/$1"; return; fi; done; echo "no $1 wrapper in $top" >&2; exit 1; }',
  'PATH="$(/usr/bin/cygpath -u "$MSVC_BIN"):/usr/bin:$PATH"',
  'CC="$(wrapper compile) cl -nologo"',
  'CXX="$CC"',
  "AR=\"$(wrapper ar-lib) 'lib -nologo $MSVC_LIB_OPTIONS'\"",
  'NM="$(/usr/bin/cygpath -u "$MSVC_NM")"',
  'LD="link -nologo"',
  "export PATH CC CXX AR NM LD",
  'exec "$@"',
].join("\n");

/**
 * The include and library directories of the layers below, which not every package finds alone,
 * and pkg-config asked for static linking: every library below is a static archive, which needs
 * the libraries it uses named on the link line too.
 */
const prefixFlags = (ctx: BuildContext): Record<string, string> => ({
  CPPFLAGS: `-I${ctx.prefix}/include`,
  LIBDIRS: `-L${ctx.prefix}/lib`,
  PKG_CONFIG: "pkg-config --static",
});

/**
 * The linker libtool runs itself on Linux. It asks the compiler for `ld` by name, and the
 * container has no GNU linker: the toolchain's lld is the one every link uses.
 */
const linkerOf = ({ toolchain, variant }: Compiled): Record<string, string> => {
  if (PLATFORMS[variant.platform].os !== "linux") {
    return {};
  }
  return { LD: `${toolchain.root}/bin/ld.lld` };
};

/** The variables of a build on macOS or Linux, where `configure` reads the toolchain from them. */
const unixEnv = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  const env = toolEnv(ctx, compiled);
  const { CPPFLAGS, LIBDIRS, PKG_CONFIG } = prefixFlags(ctx);
  return Object.assign(env, linkerOf(compiled), {
    CPPFLAGS,
    LDFLAGS: `${env["LDFLAGS"] ?? ""} ${LIBDIRS}`.trim(),
    PKG_CONFIG,
  });
};

/**
 * The variables of a build on Windows. MSVC's link options do not pass through libtool, which
 * keeps only the options it knows, so they reach `link.exe` through `_LINK_`, which it appends to
 * its command line. `LINK`, which it reads too, is the name of an automake variable, and make
 * exports a variable it found in the environment with the Makefile's value: `link.exe` would then
 * get automake's link command as options. MSYS2 rewrites any argument, and any variable, that
 * looks like a Unix path into a Windows one, which turns `cl`'s `/GS` into a file name, so it
 * rewrites no argument and not `_LINK_`: every path here is a Windows path already. `ranlib` and
 * `strip` do nothing: `lib` writes an archive's index itself, and a debug build keeps its debug
 * information in the objects.
 */
const windowsEnv = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  const { flags, toolchain } = compiled;
  const { CPPFLAGS, LIBDIRS, PKG_CONFIG } = prefixFlags(ctx);
  return Object.assign(toolEnv(ctx, compiled), {
    CPPFLAGS,
    LDFLAGS: LIBDIRS,
    MSVC_BIN: toolchain.root,
    MSVC_LIB_OPTIONS: LIBRARIAN[compiled.variant.kind],
    MSVC_NM: toolchain.nm,
    MSYS2_ARG_CONV_EXCL: "*",
    MSYS2_ENV_CONV_EXCL: "_LINK_",
    PKG_CONFIG,
    RANLIB: ":",
    STRIP: ":",
    _LINK_: flags.ldflags.join(" "),
  });
};

const envOf = (ctx: BuildContext, compiled: Compiled): Record<string, string> => {
  if (isWindows(compiled.variant)) {
    return windowsEnv(ctx, compiled);
  }
  return unixEnv(ctx, compiled);
};

/** A command run directly on macOS and Linux, and through MSYS2's shell on Windows. */
const commandOf = (compiled: Compiled, cmd: readonly string[]): string[] => {
  if (!isWindows(compiled.variant)) {
    return [...cmd];
  }
  return [MSYS2_BASH, "-c", WINDOWS_SCRIPT, "autotools", ...cmd];
};

/** On Windows, the target `configure` would otherwise guess as MSYS2's own. */
const hostOptions = ({ variant }: Compiled): string[] => {
  if (!isWindows(variant)) {
    return [];
  }
  return [`--host=${WINDOWS_HOST[PLATFORMS[variant.platform].arch]}`];
};

/**
 * Configures static libraries in the source tree, where every autotools package can be built, or
 * in the directory of it the component names, then makes and installs them. The programs and flags
 * come from the environment. `configure` is run by `sh`, which is how a package documents it and
 * what Windows needs.
 */
export const autotools = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "autotools");
  const env = envOf(ctx, compiled);
  const { directory = "" } = ctx.component;
  const cwd = join(ctx.source, directory);
  const step = (cmd: readonly string[]): Step => ({
    cmd: commandOf(compiled, cmd),
    cwd,
    env,
  });
  return [
    step([
      "sh",
      "./configure",
      `--prefix=${ctx.prefix}`,
      "--enable-static",
      "--disable-shared",
      ...hostOptions(compiled),
      ...optionsFor(ctx.component, compiled.variant),
    ]),
    step(["make", `-j${String(ctx.jobs)}`]),
    step(["make", "install"]),
  ];
};
