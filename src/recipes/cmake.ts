// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  type Step,
  baseEnv,
  compiledOf,
  isWindows,
} from "./common";
import type { Kind } from "../platform";
import { optionsFor } from "../pins";

/** The build type of each kind, for the projects that read it to choose code paths. */
const BUILD_TYPE: Readonly<Record<Kind, string>> = {
  asan: "RelWithDebInfo",
  debug: "Debug",
  release: "Release",
};

const CONFIGS = ["RELEASE", "RELWITHDEBINFO", "DEBUG"] as const;
const LINKS = ["EXE", "SHARED", "MODULE"] as const;
const PER_CONFIG = [
  "C_FLAGS",
  "CXX_FLAGS",
  ...LINKS.map((link) => `${link}_LINKER_FLAGS`),
  "STATIC_LINKER_FLAGS",
];

/**
 * CMake adds flags of its own for each build type, such as `-O3` for Release and, with MSVC,
 * `/RTC1` and `/INCREMENTAL` for Debug. They are set empty, so that the variant's flags are the
 * only ones a build gets.
 */
const NO_CONFIG_FLAGS = CONFIGS.flatMap((config) =>
  PER_CONFIG.map((variable) => `-DCMAKE_${variable}_${config}=`),
);

/** `lib.exe` writes no time stamps with `/Brepro`, and archives `/GL` objects only with `/LTCG`. */
const LIBRARIAN: Readonly<Record<Kind, string>> = {
  asan: "/Brepro",
  debug: "/Brepro",
  release: "/LTCG /Brepro",
};

/**
 * On Windows every variant links the VC runtime statically (`/MT`), and an old project's policy
 * is set so that CMake applies it. CMake 4 adds `/RTC1` and `/Zi` to Debug through its own
 * run-time check and debug information settings, outside the per-configuration flags; set empty,
 * they add nothing.
 */
const windowsDefinitions = ({ variant }: Compiled): string[] => {
  if (!isWindows(variant)) {
    return [];
  }
  return [
    "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW",
    "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
    "-DCMAKE_MSVC_RUNTIME_CHECKS=",
    "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=",
    `-DCMAKE_STATIC_LINKER_FLAGS=${LIBRARIAN[variant.kind]}`,
  ];
};

/**
 * The archiver is the toolchain's `llvm-ar`, so that the archives of ThinLTO bitcode get a symbol
 * index. Libraries go to `lib` on every system, as Meson's do. CMake's FindZLIB is told that zlib
 * is static: only then does it look for the names zlib gives a static library with MSVC
 * (`libzs.lib`, and `libzsd.lib` in a debug build).
 */
const definitions = (ctx: BuildContext, compiled: Compiled): string[] => {
  const { flags, toolchain, variant } = compiled;
  const ldflags = flags.ldflags.join(" ");
  return [
    `-DCMAKE_BUILD_TYPE=${BUILD_TYPE[variant.kind]}`,
    ...NO_CONFIG_FLAGS,
    `-DCMAKE_INSTALL_PREFIX=${ctx.prefix}`,
    `-DCMAKE_PREFIX_PATH=${ctx.prefix}`,
    "-DCMAKE_INSTALL_LIBDIR=lib",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    "-DZLIB_USE_STATIC_LIBS=ON",
    `-DCMAKE_C_FLAGS=${flags.cflags.join(" ")}`,
    `-DCMAKE_CXX_FLAGS=${flags.cxxflags.join(" ")}`,
    ...LINKS.map((link) => `-DCMAKE_${link}_LINKER_FLAGS=${ldflags}`),
    `-DCMAKE_C_COMPILER=${toolchain.cc}`,
    `-DCMAKE_CXX_COMPILER=${toolchain.cxx}`,
    `-DCMAKE_AR=${toolchain.ar}`,
    `-DCMAKE_RANLIB=${toolchain.ranlib}`,
    ...windowsDefinitions(compiled),
  ];
};

/** Configures for Ninja, with the component's options last so that they override, then builds. */
export const cmake = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "cmake");
  const env = baseEnv(ctx, compiled);
  const { build, source } = ctx;
  return [
    {
      cmd: [
        "cmake",
        "-S",
        source,
        "-B",
        build,
        "-G",
        "Ninja",
        ...definitions(ctx, compiled),
        ...optionsFor(ctx.component, compiled.variant),
      ],
      cwd: build,
      env,
    },
    { cmd: ["cmake", "--build", build, "--parallel", String(ctx.jobs)], cwd: build, env },
    { cmd: ["cmake", "--install", build], cwd: build, env },
  ];
};
