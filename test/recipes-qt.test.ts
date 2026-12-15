// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BARE, PREFIX, contextOf } from "./recipe-support";
import { type BuildContext, RECIPES, type Recipe, type Step } from "../src/recipes";
import { type Component, type LayerName, optionsFor } from "../src/pins";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { QT } from "./component-fixture";
import { RefusalError } from "../src/lib";
import { qtOptions } from "../src/recipes/qt";

const HOST = `${PREFIX}/host`;
const NEXT = 1;
/** What `findIndex` returns when nothing matches. */
const ABSENT = -1;

const qtRecipe = (): Recipe => {
  const { qt } = RECIPES;
  if (!qt) {
    throw new Error("no qt recipe");
  }
  return qt;
};

const moduleNamed = (name: string, layers: readonly LayerName[]): Component =>
  Object.assign(globalThis.structuredClone(QT), { layers, name });

const contextIn = (layer: LayerName, component: Component, variant: Variant): BuildContext =>
  Object.assign(contextOf(variant, component), { layer });

const configureOf = (ctx: BuildContext): readonly string[] => {
  const [configure] = qtRecipe()(ctx);
  if (!configure) {
    throw new Error("the qt recipe has no steps");
  }
  return configure.cmd;
};

const isDefinitionOf = (arg: string, name: string): boolean => arg.startsWith(`-D${name}=`);

/** The value of the `-D<name>=` definition, which must be given. */
const valueOf = (args: readonly string[], name: string): string => {
  const index = args.findIndex((arg) => isDefinitionOf(arg, name));
  if (index === ABSENT) {
    throw new Error(`-D${name} is not given`);
  }
  return String(args[index]).slice(`-D${name}=`.length);
};

describe.each(VARIANTS.map((variant) => [variant.id, variant] as const))("%s", (_id, variant) => {
  const qtbase = moduleNamed("qtbase", ["qt-tools-base", "qt"]);
  const qtdeclarative = moduleNamed("qtdeclarative", ["qt-tools-rest", "qt"]);

  test("the qt layer installs into the prefix, finds only the prefix, and names the host tools", () => {
    const args = configureOf(contextIn("qt", qtbase, variant));
    expect(valueOf(args, "CMAKE_INSTALL_PREFIX")).toBe(PREFIX);
    expect(valueOf(args, "CMAKE_PREFIX_PATH")).toBe(PREFIX);
    const options = qtOptions(qtbase, variant, HOST);
    expect(args.slice(-options.length)).toEqual(options);
  });

  test.each([
    ["qt-tools-base", qtbase],
    ["qt-tools-rest", qtdeclarative],
  ] as const)(
    "the %s layer installs under host/, finds its own Qt first, and names no host tools",
    (layer, module) => {
      const args = configureOf(contextIn(layer, module, variant));
      expect(valueOf(args, "CMAKE_INSTALL_PREFIX")).toBe(HOST);
      expect(valueOf(args, "CMAKE_PREFIX_PATH")).toBe(`${HOST};${PREFIX}`);
      expect(args.some((arg) => isDefinitionOf(arg, "QT_HOST_PATH"))).toBe(false);
      const options = optionsFor(module, variant);
      expect(args.slice(-options.length)).toEqual(options);
    },
  );

  test("a module is configured with the variant's static build, then built and installed", () => {
    const [, ...rest]: Step[] = qtRecipe()(contextIn("qt", qtbase, variant));
    const configure = configureOf(contextIn("qt", qtbase, variant));
    expect(configure).toContain("-DBUILD_SHARED_LIBS=OFF");
    expect(configure[configure.indexOf("-G") + NEXT]).toBe("Ninja");
    expect(rest.map(({ cmd: [program, action] }) => [program, action])).toEqual([
      ["cmake", "--build"],
      ["cmake", "--install"],
    ]);
    if (PLATFORMS[variant.platform].os === "windows") {
      expect(configure).toContain("-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded");
    }
  });
});

/** The value of the last `-D<name>=` definition, the one CMake keeps. */
const lastValueOf = (args: readonly string[], name: string): string => {
  const found = args.findLast((arg) => isDefinitionOf(arg, name)) ?? "";
  if (found === "") {
    throw new Error(`-D${name} is not given`);
  }
  return found.slice(`-D${name}=`.length);
};

/** The flags a variant's Qt is expected to keep: with MSVC, the path map in backslashes. */
const expectedFlags = (given: readonly string[], variant: Variant): string[] =>
  given.map((flag) => {
    if (PLATFORMS[variant.platform].os === "windows" && flag.startsWith("/pathmap:")) {
      return String.raw`/pathmap:\work=.`;
    }
    return flag;
  });

describe.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
  "%s: cl's path map",
  (_id, variant) => {
    test.each(["qt-tools-base", "qt"] as const)(
      "a module of the %s layer is compiled with the variant's flags, the path map in backslashes with MSVC",
      (layer) => {
        const ctx = contextIn(layer, moduleNamed("qtbase", [layer]), variant);
        const args = configureOf(ctx);
        const { flags } = ctx;
        if (!flags) {
          throw new Error("the context has no flags");
        }
        expect(lastValueOf(args, "CMAKE_C_FLAGS").split(" ")).toEqual(
          expectedFlags(flags.cflags, variant),
        );
        expect(lastValueOf(args, "CMAKE_CXX_FLAGS").split(" ")).toEqual(
          expectedFlags(flags.cxxflags, variant),
        );
      },
    );
  },
);

describe("refusals", () => {
  const [variant] = VARIANTS;
  if (!variant) {
    throw new Error("no variant");
  }

  test.each([
    ["qt-tools-base", "qtsvg"],
    ["qt-tools-base", "qtdeclarative"],
    ["qt-tools-rest", "qtbase"],
    ["qt", "qttools"],
    ["qt", "qtwebengine"],
  ] as const)("the %s layer refuses %s, which is not one of its modules", (layer, name) => {
    const ctx = contextIn(layer, moduleNamed(name, [layer]), variant);
    expect(() => qtRecipe()(ctx)).toThrow(RefusalError);
  });

  test("a layer that is not Qt's is refused", () => {
    const ctx = contextIn("base", moduleNamed("qtbase", ["base"]), variant);
    expect(() => qtRecipe()(ctx)).toThrow(RefusalError);
  });

  test("a module is refused without a variant's flags and toolchain", () => {
    const ctx: BuildContext = Object.assign(globalThis.structuredClone(BARE), {
      component: moduleNamed("qtbase", ["qt"]),
      layer: "qt" as const,
    });
    expect(() => qtRecipe()(ctx)).toThrow(RefusalError);
  });
});
