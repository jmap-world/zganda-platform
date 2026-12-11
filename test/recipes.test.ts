// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BARE, EPOCH, JOBS, PREFIX, TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { type BuildSystem, optionsFor } from "../src/pins";
import { type FlagsView, RECIPES, type Recipe, type Step } from "../src/recipes";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { ALPHA } from "./component-fixture";
import { RefusalError } from "../src/lib";

const NEXT = 1;
const NOT_FOUND = -1;
const COMMAND_WORDS = 2;
const FIRST = 0;

const recipeOf = (build: BuildSystem): Recipe => {
  const { [build]: recipe } = RECIPES;
  if (!recipe) {
    throw new Error(`no recipe for ${build}`);
  }
  return recipe;
};

const stepsOf = (build: BuildSystem, variant: Variant): Step[] =>
  recipeOf(build)(contextOf(variant));

/** The arguments of the first step, which configures. */
const configureArgs = (build: BuildSystem, variant: Variant): readonly string[] => {
  const [configure] = stepsOf(build, variant);
  if (!configure) {
    throw new Error(`the ${build} recipe has no steps`);
  }
  return configure.cmd;
};

const isWindows = (variant: Variant): boolean => PLATFORMS[variant.platform].os === "windows";

const LINUX = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "linux");
if (!LINUX) {
  throw new Error("VARIANTS has no Linux variant");
}
const UNIX: Variant = LINUX;

const BUILD_TYPE = { asan: "RelWithDebInfo", debug: "Debug", release: "Release" } as const;
const COMPILE_RECIPES: readonly BuildSystem[] = [
  "cmake",
  "meson",
  "autotools",
  "configure",
  "openssl",
];

interface CmakeCase {
  readonly what: string;
  /** The arguments the configure step of `variant` must contain. */
  readonly wanted: (variant: Variant, flags: FlagsView) => readonly string[];
}

const CMAKE_CASES: readonly CmakeCase[] = [
  {
    wanted: (variant) => [`-DCMAKE_BUILD_TYPE=${BUILD_TYPE[variant.kind]}`],
    what: "sets the build type of the variant's kind",
  },
  {
    wanted: () =>
      ["RELEASE", "RELWITHDEBINFO", "DEBUG"].flatMap((config) => [
        `-DCMAKE_C_FLAGS_${config}=`,
        `-DCMAKE_CXX_FLAGS_${config}=`,
      ]),
    what: "empties every configuration's own flags, so that Flags is their only source",
  },
  {
    wanted: () => [`-DCMAKE_INSTALL_PREFIX=${PREFIX}`, `-DCMAKE_PREFIX_PATH=${PREFIX}`],
    what: "installs into the prefix and finds the layers below there",
  },
  {
    wanted: () => ["-DBUILD_SHARED_LIBS=OFF", "-DCMAKE_POSITION_INDEPENDENT_CODE=ON"],
    what: "builds static, position-independent libraries",
  },
  {
    wanted: () => ["-DZLIB_USE_STATIC_LIBS=ON"],
    what: "finds the static zlib of the layer below by its static names",
  },
  {
    wanted: (_variant, flags) => [
      `-DCMAKE_C_FLAGS=${flags.cflags.join(" ")}`,
      `-DCMAKE_CXX_FLAGS=${flags.cxxflags.join(" ")}`,
      ...["EXE", "SHARED", "MODULE"].map(
        (link) => `-DCMAKE_${link}_LINKER_FLAGS=${flags.ldflags.join(" ")}`,
      ),
    ],
    what: "passes the variant's flags",
  },
  {
    wanted: () => [
      `-DCMAKE_C_COMPILER=${TOOLCHAIN.cc}`,
      `-DCMAKE_CXX_COMPILER=${TOOLCHAIN.cxx}`,
      `-DCMAKE_AR=${TOOLCHAIN.ar}`,
      `-DCMAKE_RANLIB=${TOOLCHAIN.ranlib}`,
    ],
    what: "uses the toolchain's compilers and archiver",
  },
  {
    wanted: (variant): string[] => {
      if (!isWindows(variant)) {
        return [];
      }
      return ["-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"];
    },
    what: "links the VC runtime statically on Windows, as /MT does",
  },
  {
    wanted: (variant): string[] => {
      if (!isWindows(variant)) {
        return [];
      }
      return ["-DCMAKE_MSVC_RUNTIME_CHECKS=", "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT="];
    },
    what: "adds neither MSVC's run-time checks nor its debug information format on Windows",
  },
  {
    wanted: (variant, flags): string[] => {
      if (!isWindows(variant)) {
        return [];
      }
      expect(flags.cxxflags).toContain("/EHsc");
      return [`-DCMAKE_CXX_FLAGS=${flags.cxxflags.join(" ")}`];
    },
    what: "compiles Windows C++ with standard exceptions, /EHsc",
  },
];

/** The words of the `CMAKE_STATIC_LINKER_FLAGS` definition, if there is one. */
const librarianFlags = (args: readonly string[]): string[] => {
  const definition = args.find((arg) => arg.startsWith("-DCMAKE_STATIC_LINKER_FLAGS=")) ?? "";
  return definition.split(/[= ]/u);
};

describe.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
  "the cmake recipe for %s",
  (_id, variant) => {
    const args = configureArgs("cmake", variant);

    test.each(CMAKE_CASES.map((entry) => [entry.what, entry] as const))("%s", (_what, entry) => {
      for (const arg of entry.wanted(variant, flagsOf(variant))) {
        expect(args).toContain(arg);
      }
    });

    test("generates for Ninja", () => {
      expect(args[args.indexOf("-G") + NEXT]).toBe("Ninja");
      expect(args.indexOf("-G")).not.toBe(NOT_FOUND);
    });

    test.if(isWindows(variant) && variant.kind === "release")(
      "archives /GL objects with /LTCG",
      () => {
        expect(librarianFlags(args)).toContain("/LTCG");
      },
    );

    test("puts the component's options last, so that they override, then builds and installs", () => {
      const options = optionsFor(ALPHA, variant);
      expect(args.slice(-options.length)).toEqual(options);
      const later = stepsOf("cmake", variant).slice(NEXT);
      expect(later.map((step) => step.cmd.slice(FIRST, COMMAND_WORDS))).toEqual([
        ["cmake", "--build"],
        ["cmake", "--install"],
      ]);
    });
  },
);

test("the meson recipe builds static libraries with no flags of its own, into the prefix's lib", () => {
  const args = configureArgs("meson", UNIX);
  for (const arg of [
    "--default-library=static",
    "--buildtype=plain",
    "-Db_pie=true",
    `--prefix=${PREFIX}`,
    "--libdir=lib",
  ]) {
    expect(args).toContain(arg);
  }
});

test("the autotools recipe configures static libraries into the prefix, then makes and installs them", () => {
  expect(stepsOf("autotools", UNIX).map((step) => step.cmd)).toEqual([
    [
      "sh",
      "./configure",
      `--prefix=${PREFIX}`,
      "--enable-static",
      "--disable-shared",
      ...optionsFor(ALPHA, UNIX),
    ],
    ["make", `-j${String(JOBS)}`],
    ["make", "install"],
  ]);
});

const WINDOWS = VARIANTS.find((variant) => isWindows(variant));
if (!WINDOWS) {
  throw new Error("VARIANTS has no Windows variant");
}
const WINDOWS_VARIANT: Variant = WINDOWS;

test("the meson recipe leaves the C runtime on Windows to the flags' /MT", () => {
  expect(configureArgs("meson", WINDOWS_VARIANT)).toContain("-Db_vscrt=none");
  expect(configureArgs("meson", UNIX)).not.toContain("-Db_vscrt=none");
});

/** The command of the meson recipe's last step for a variant. */
const lastMesonCommand = (variant: Variant): readonly string[] => {
  const steps = stepsOf("meson", variant);
  const { [steps.length - NEXT]: last } = steps;
  if (!last) {
    throw new Error("the meson recipe has no steps");
  }
  return last.cmd;
};

test("the meson recipe renames static libraries on Windows to the names MSVC's linker looks for", () => {
  expect(lastMesonCommand(WINDOWS_VARIANT).join(" ")).toEndWith(
    `${BARE.repoRoot}/src/meson-names.ts ${BARE.build}`,
  );
  expect(lastMesonCommand(UNIX).join(" ")).not.toContain("meson-names");
});

test("the configure recipe leaves the programs on Windows to FFmpeg's MSVC toolchain", () => {
  const args = configureArgs("configure", WINDOWS_VARIANT);
  const named = args.filter((arg) => /^--(?:cc|cxx|ranlib|nm)=/u.test(arg));
  expect(named).toEqual([]);
  expect(configureArgs("configure", UNIX)).toContain(`--nm=${TOOLCHAIN.nm}`);
});

test.each(["meson", "autotools"] as const)(
  "the %s recipe's environment names the toolchain's programs and the variant's flags",
  (build) => {
    const flags = flagsOf(UNIX);
    for (const step of stepsOf(build, UNIX)) {
      expect(step.env).toMatchObject({
        AR: TOOLCHAIN.ar,
        CC: TOOLCHAIN.cc,
        CFLAGS: flags.cflags.join(" "),
        CXX: TOOLCHAIN.cxx,
        CXXFLAGS: flags.cxxflags.join(" "),
        RANLIB: TOOLCHAIN.ranlib,
      });
      const { LDFLAGS = "" } = step.env;
      expect(LDFLAGS.startsWith(flags.ldflags.join(" "))).toBe(true);
    }
  },
);

test("the configure recipe names the prefix, the toolchain's programs and the variant's flags", () => {
  const flags = flagsOf(UNIX);
  const args = configureArgs("configure", UNIX);
  for (const arg of [
    `--prefix=${PREFIX}`,
    `--cc=${TOOLCHAIN.cc}`,
    `--cxx=${TOOLCHAIN.cxx}`,
    `--ar=${TOOLCHAIN.ar}`,
    `--extra-cflags=-I${PREFIX}/include ${flags.cflags.join(" ")}`,
    `--extra-ldflags=-L${PREFIX}/lib ${flags.ldflags.join(" ")}`,
  ]) {
    expect(args).toContain(arg);
  }
});

/** Every word of a step: its arguments and its variables' values, split at spaces and `=`. */
const wordsOf = (step: Step): string[] =>
  [...step.cmd, ...Object.values(step.env)].flatMap((arg) => arg.split(/[ =]/u));

describe.each(COMPILE_RECIPES.map((build) => [build] as const))("every %s step", (build) => {
  const all = VARIANTS.flatMap((variant) =>
    stepsOf(build, variant).map((step) => ({ step, variant })),
  );

  test("asks for no -O3, and on Windows for no run-time checks", () => {
    for (const { step, variant } of all) {
      const words = wordsOf(step);
      expect(words).not.toContain("-O3");
      if (isWindows(variant)) {
        expect(words.filter((word) => word.startsWith("/RTC"))).toEqual([]);
      }
    }
  });

  test("has SOURCE_DATE_EPOCH in its environment", () => {
    for (const { step } of all) {
      expect(step.env["SOURCE_DATE_EPOCH"]).toBe(String(EPOCH));
    }
  });

  test("is refused without a variant's flags and toolchain", () => {
    expect(() => recipeOf(build)(BARE)).toThrow(RefusalError);
  });
});
