// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { RECIPES, type Step } from "../src/recipes";
import { TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { describe, expect, test } from "bun:test";
import { LIBRARIAN } from "../src/recipes/common";
import { MSYS2_BASH } from "../src/recipes/autotools";

const FIRST = 0;
const NONE = 0;
const COMMAND_WORDS = 2;

const WINDOWS = VARIANTS.filter((variant) => PLATFORMS[variant.platform].os === "windows");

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

    test("archives with lib.exe and the librarian's options of the variant's kind", () => {
      const [configure = { cmd: [] }] = steps;
      expect(configure.cmd).toContain(`--ar=lib.exe ${LIBRARIAN[variant.kind]}`);
    });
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
