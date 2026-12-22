// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { RECIPES, type Step } from "../src/recipes";
import { TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { describe, expect, test } from "bun:test";
import { MSYS2_BASH } from "../src/recipes/autotools";

const FIRST = 0;
const NONE = 0;
const COMMAND_WORDS = 2;
const ONE = 1;

const WINDOWS = VARIANTS.filter((variant) => PLATFORMS[variant.platform].os === "windows");

const withoutGl = (list: readonly string[]): string[] => list.filter((flag) => flag !== "/GL");

const stepsOf = (variant: Variant): Step[] => {
  const { configure } = RECIPES;
  if (!configure) {
    throw new Error("no configure recipe");
  }
  return configure(contextOf(variant));
};

describe.each(WINDOWS.map((variant) => [variant.id, variant] as const))(
  "the configure recipe on %s",
  (_id, variant) => {
    const steps = stepsOf(variant);

    test("runs every step through MSYS2's shell, with MSVC's directory and no path rewriting", () => {
      for (const step of steps) {
        expect(step.cmd.slice(FIRST, COMMAND_WORDS)).toEqual([MSYS2_BASH, "-c"]);
        expect(step.env).toMatchObject({ MSVC_BIN: TOOLCHAIN.root, MSYS2_ARG_CONV_EXCL: "*" });
      }
    });

    test("names the library directory to MSVC's linker in its own spelling", () => {
      const [configure = { cmd: [] }] = steps;
      const ldflags = configure.cmd.find((arg) => arg.startsWith("--extra-ldflags="));
      expect(ldflags).toStartWith(`--extra-ldflags=-libpath:${contextOf(variant).prefix}/lib `);
    });

    test("names configure's log, whose end a failed configure shows", () => {
      const [configure = { cmd: [] }] = steps;
      expect(configure).toMatchObject({ log: `${contextOf(variant).source}/ffbuild/config.log` });
    });

    test("archives with lib.exe, without /LTCG", () => {
      const [configure = { cmd: [] }] = steps;
      const ar = configure.cmd.filter((arg) => arg.startsWith("--ar="));
      expect(ar).toHaveLength(ONE);
      expect(ar.join(" ")).toStartWith("--ar=lib.exe ");
      expect(ar.join(" ")).not.toContain("/LTCG");
    });

    test("compiles without /GL but otherwise with the variant's flags, and links with them", () => {
      const flags = flagsOf(variant);
      const [configure = { cmd: [] }] = steps;
      const value = (option: string): string[] =>
        (configure.cmd.find((arg) => arg.startsWith(`${option}=`)) ?? "").split(" ").slice(ONE);
      expect(value("--extra-cflags")).toEqual(withoutGl(flags.cflags));
      expect(value("--extra-cxxflags")).toEqual(withoutGl(flags.cxxflags));
      expect(value("--extra-ldflags")).toEqual([...flags.ldflags]);
    });
  },
);

test.each(WINDOWS.map((variant) => [variant.id, variant] as const))(
  "the configure recipe gives no step of %s /GL, in its arguments or its environment",
  (_id, variant) => {
    for (const { cmd, env } of stepsOf(variant)) {
      const given = [
        ...cmd.filter((arg) => !arg.startsWith("--extra-ldflags=")),
        ...Object.keys(env)
          .filter((name) => name !== "LDFLAGS")
          .map((name) => `${name}=${String(env[name])}`),
      ];
      expect(given.filter((text) => text.includes("/GL"))).toEqual([]);
    }
  },
);

const UNIX = VARIANTS.filter((variant) => PLATFORMS[variant.platform].os !== "windows");

test.each(UNIX.map((variant) => [variant.id, variant] as const))(
  "the configure recipe builds the programs run during the build of %s with the variant's compiler and flags",
  (_id, variant) => {
    const flags = flagsOf(variant);
    const [configure = { cmd: [] }] = stepsOf(variant);
    for (const arg of [
      `--host-cc=${TOOLCHAIN.cc}`,
      `--host-cflags=${flags.cflags.join(" ")}`,
      `--host-ldflags=${flags.ldflags.join(" ")}`,
    ]) {
      expect(configure.cmd).toContain(arg);
    }
  },
);

test.each(VARIANTS.map((variant) => [variant.id, variant] as const))(
  "the configure recipe tells configure of %s about ThinLTO exactly when the variant's flags use it",
  (_id, variant) => {
    const [configure = { cmd: [] }] = stepsOf(variant);
    const thin = flagsOf(variant).cflags.includes("-flto=thin");
    expect(thin).toBe(variant.kind === "release" && PLATFORMS[variant.platform].os !== "windows");
    const lto = configure.cmd.filter((arg) => arg.startsWith("--enable-lto"));
    expect(lto.length > NONE).toBe(thin);
    expect(lto.filter((arg) => arg !== "--enable-lto=thin")).toEqual([]);
  },
);

test("the variants whose FFmpeg leaves out /GL are Windows release, where the flags carry it", () => {
  const carrying = VARIANTS.filter((variant) => flagsOf(variant).cflags.includes("/GL"));
  expect(carrying.map((variant) => variant.id)).toEqual(
    WINDOWS.filter((variant) => variant.kind === "release").map((variant) => variant.id),
  );
});
