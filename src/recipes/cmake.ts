// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type BuildContext,
  type Compiled,
  LIBRARIAN,
  type Step,
  baseEnv,
  compiledOf,
  isWindows,
} from "./common";
import { type Kind, PLATFORMS } from "../platform";
import { cmakeFence, cmakePython } from "../host-fence";
import { PREFIX_NAME } from "../clang-flags";
import { namesOf } from "../build-paths";
import { optionsFor } from "../pins";

/** The build type of each kind, for the projects that read it to choose code paths. */
const BUILD_TYPE: Readonly<Record<Kind, string>> = {
  debug: "Debug",
  release: "Release",
};

const CONFIGS = ["RELEASE", "RELWITHDEBINFO", "DEBUG"] as const;
const LINKS = ["EXE", "SHARED", "MODULE"] as const;
const PER_CONFIG = [
  "C_FLAGS",
  "CXX_FLAGS",
  "ASM_FLAGS",
  ...LINKS.map((link) => `${link}_LINKER_FLAGS`),
  "STATIC_LINKER_FLAGS",
];

/** The per-configuration flags that compile, which a Windows debug variant's prefix maps go in. */
const COMPILE_FLAGS: ReadonlySet<string> = new Set(["C_FLAGS", "CXX_FLAGS"]);

/**
 * A Windows debug variant's maps of the prefix, under each name builds write it by, to the name
 * the macOS flags write it as. A debug variant defines `QT_FORCE_ASSERTS`, so the asserts in Qt's
 * inline functions expand `__FILE__` to the path of a header under the prefix, and every program
 * built would hold it; a release variant compiles those asserts out. `cl` matches a map whether a
 * path is written with `/` or `\`. The long name of the prefix holds a space, so its map is
 * quoted, which only CMake keeps: other builds split their flags at every space. The maps go in
 * the Debug flags and not in `CMAKE_C_FLAGS`, which Qt WebEngine writes into a GN string, where a
 * quote ends the string.
 */
const prefixMaps = ({ variant }: Compiled, prefix: string): string => {
  if (!isWindows(variant) || variant.kind !== "debug") {
    return "";
  }
  return namesOf(prefix)
    .map((name) => {
      const map = `/pathmap:${name}=${PREFIX_NAME}`;
      if (name.includes(" ")) {
        return `"${map}"`;
      }
      return map;
    })
    .join(" ");
};

/**
 * CMake adds flags of its own for each build type, such as `-O3` for Release and, with MSVC,
 * `/RTC1` and `/INCREMENTAL` for Debug. They are replaced, so that the variant's flags are the
 * only ones a build gets, with a Windows debug variant's prefix maps.
 */
const configFlags = (compiled: Compiled, prefix: string): string[] => {
  const maps = prefixMaps(compiled, prefix);
  return CONFIGS.flatMap((config) =>
    PER_CONFIG.map((variable) => {
      if (config === "DEBUG" && COMPILE_FLAGS.has(variable)) {
        return `-DCMAKE_${variable}_${config}=${maps}`;
      }
      return `-DCMAKE_${variable}_${config}=`;
    }),
  );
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
 * The flags of a project's assembly sources (`.S`, preprocessed and assembled by clang), which
 * CMake does not take from the C flags. Without them an object of assembly lacks what the
 * variant's flags give the code around it, such as the deployment target. With MSVC the C flags
 * are `cl`'s, which assembles nothing; MASM and armasm are languages of their own.
 */
const asmDefinitions = ({ flags, variant }: Compiled): string[] => {
  if (isWindows(variant)) {
    return [];
  }
  return [`-DCMAKE_ASM_FLAGS=${flags.cflags.join(" ")}`];
};

/**
 * The compilers and flags of Objective-C and Objective-C++, which are settings of their own in
 * CMake: it does not take them from those of C and C++. Qt and KDE compile their macOS code as
 * Objective-C++, a few `.cpp` files of Qt's among it. Without these definitions that code is
 * compiled by a compiler CMake searches for itself, with the build type's own flags only: it
 * gets none of the variant's flags, so none of its path maps either. No other system compiles
 * Objective-C.
 */
const objcDefinitions = ({ flags, toolchain, variant }: Compiled): string[] => {
  if (PLATFORMS[variant.platform].os !== "macos") {
    return [];
  }
  return [
    `-DCMAKE_OBJC_COMPILER=${toolchain.cc}`,
    `-DCMAKE_OBJCXX_COMPILER=${toolchain.cxx}`,
    `-DCMAKE_OBJC_FLAGS=${flags.cflags.join(" ")}`,
    `-DCMAKE_OBJCXX_FLAGS=${flags.cxxflags.join(" ")}`,
    ...CONFIGS.flatMap((config) => [
      `-DCMAKE_OBJC_FLAGS_${config}=`,
      `-DCMAKE_OBJCXX_FLAGS_${config}=`,
    ]),
  ];
};

/**
 * The archiver is the toolchain's `llvm-ar`, so that the archives of ThinLTO bitcode get a symbol
 * index. Libraries go to `lib` on every system, as Meson's do. CMake's FindZLIB is told that zlib
 * is static: only then does it look for the names zlib gives a static library with MSVC
 * (`libzs.lib`, and `libzsd.lib` in a debug build).
 */
const definitions = (
  places: Pick<CmakeProject, "install" | "search">,
  compiled: Compiled,
  prefix: string,
): string[] => {
  const { flags, toolchain, variant } = compiled;
  const ldflags = flags.ldflags.join(" ");
  return [
    `-DCMAKE_BUILD_TYPE=${BUILD_TYPE[variant.kind]}`,
    ...configFlags(compiled, prefix),
    `-DCMAKE_INSTALL_PREFIX=${places.install}`,
    `-DCMAKE_PREFIX_PATH=${places.search.join(";")}`,
    "-DCMAKE_INSTALL_LIBDIR=lib",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    "-DZLIB_USE_STATIC_LIBS=ON",
    `-DCMAKE_C_FLAGS=${flags.cflags.join(" ")}`,
    `-DCMAKE_CXX_FLAGS=${flags.cxxflags.join(" ")}`,
    ...asmDefinitions(compiled),
    ...objcDefinitions(compiled),
    ...LINKS.map((link) => `-DCMAKE_${link}_LINKER_FLAGS=${ldflags}`),
    `-DCMAKE_C_COMPILER=${toolchain.cc}`,
    `-DCMAKE_CXX_COMPILER=${toolchain.cxx}`,
    `-DCMAKE_AR=${toolchain.ar}`,
    `-DCMAKE_RANLIB=${toolchain.ranlib}`,
    ...windowsDefinitions(compiled),
  ];
};

/**
 * How a recipe builds a CMake project: where it installs, the prefixes it searches for packages,
 * in order, and its options. `recipe` names the recipe in the refusal of a layer built for every
 * platform. `envOf` gives variables its steps need beyond the variant's, for tools the project
 * runs that read the environment and not CMake's settings.
 */
export interface CmakeProject {
  readonly recipe: string;
  readonly install: string;
  readonly search: readonly string[];
  readonly optionsOf: (compiled: Compiled) => readonly string[];
  readonly envOf?: (compiled: Compiled) => Readonly<Record<string, string>>;
}

const noEnv = (): Readonly<Record<string, string>> => ({});

/** Configures for Ninja, with the options last so that they override, then builds and installs. */
export const cmakeSteps = (ctx: BuildContext, project: CmakeProject): Step[] => {
  const compiled = compiledOf(ctx, project.recipe);
  const envOf = project.envOf ?? noEnv;
  const env = Object.assign(baseEnv(ctx, compiled), envOf(compiled));
  const { build, source } = ctx;
  const { os } = PLATFORMS[compiled.variant.platform];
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
        ...cmakeFence(os),
        ...definitions(project, compiled, ctx.prefix),
        ...cmakePython(os, ctx.python, `\`${ctx.component.name}\``),
        ...project.optionsOf(compiled),
      ],
      cwd: build,
      env,
    },
    { cmd: ["cmake", "--build", build, "--parallel", String(ctx.jobs)], cwd: build, env },
    { cmd: ["cmake", "--install", build], cwd: build, env },
  ];
};

/** Builds a CMake project into the prefix, with the component's options. */
export const cmake = (ctx: BuildContext): Step[] =>
  cmakeSteps(ctx, {
    install: ctx.prefix,
    optionsOf: (compiled) => optionsFor(ctx.component, compiled.variant),
    recipe: "cmake",
    search: [ctx.prefix],
  });
