// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, optionsFor } from "../src/pins";
import { JOBS, PREFIX, TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { RECIPES, type Step } from "../src/recipes";
import { expect, test } from "bun:test";
import { ALPHA } from "./component-fixture";
import { MSYS2_BASH } from "../src/recipes/autotools";
import { sumOf } from "./pins-support";

const FIRST = 0;
const COMMAND_WORDS = 2;
const HOSTS = { arm64: "aarch64-w64-mingw32", x64: "x86_64-w64-mingw32" } as const;

const variantOn = (os: string): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === os);
  if (!found) {
    throw new Error(`VARIANTS has no ${os} variant`);
  }
  return found;
};

const LINUX = variantOn("linux");
const WINDOWS = variantOn("windows");

const stepsOf = (build: "autotools" | "meson" | "openssl", variant: Variant): Step[] => {
  const { [build]: recipe } = RECIPES;
  if (!recipe) {
    throw new Error(`no recipe for ${build}`);
  }
  return recipe(contextOf(variant));
};

test("the autotools recipe finds the layers below through its flags and a static pkg-config", () => {
  for (const step of stepsOf("autotools", LINUX)) {
    expect(step.env).toMatchObject({
      CPPFLAGS: `-I${PREFIX}/include`,
      LD: `${TOOLCHAIN.root}/bin/ld.lld`,
      PKG_CONFIG: "pkg-config --static",
    });
    const { LDFLAGS = "" } = step.env;
    expect(LDFLAGS.endsWith(` -L${PREFIX}/lib`)).toBe(true);
  }
});

test("the autotools recipe runs every step on Windows through MSYS2's shell, for MSVC", () => {
  const steps = stepsOf("autotools", WINDOWS);
  for (const step of steps) {
    expect(step.cmd.slice(FIRST, COMMAND_WORDS)).toEqual([MSYS2_BASH, "-c"]);
    expect(step.env).toMatchObject({
      MSVC_BIN: TOOLCHAIN.root,
      MSVC_NM: TOOLCHAIN.nm,
      MSYS2_ARG_CONV_EXCL: "*",
    });
  }
});

test("the autotools recipe gives lib the reproducible options, and /LTCG in release, as CMake does", () => {
  const windows = VARIANTS.filter((variant) => PLATFORMS[variant.platform].os === "windows");
  const options = windows.map((variant): string => {
    const [configure = { cmd: [], cwd: "", env: {} }] = stepsOf("autotools", variant);
    const { MSVC_LIB_OPTIONS = "" } = configure.env;
    expect(configure.cmd.join(" ")).toContain("lib -nologo $MSVC_LIB_OPTIONS");
    return `${variant.kind} ${MSVC_LIB_OPTIONS}`;
  });
  expect(new Set(options)).toEqual(new Set(["debug /Brepro", "release /LTCG /Brepro"]));
});

test("the autotools recipe gives MSVC's options to cl and link.exe directly, past libtool", () => {
  const flags = flagsOf(WINDOWS);
  for (const step of stepsOf("autotools", WINDOWS)) {
    expect(step.env).toMatchObject({
      LDFLAGS: `-L${PREFIX}/lib`,
      MSYS2_ENV_CONV_EXCL: "_LINK_",
      _LINK_: flags.ldflags.join(" "),
    });
    expect(Object.keys(step.env)).not.toContain("LINK");
  }
});

test("the autotools recipe names the Windows target for configure, and no target elsewhere", () => {
  const [windows] = stepsOf("autotools", WINDOWS);
  const [linux] = stepsOf("autotools", LINUX);
  const { arch } = PLATFORMS[WINDOWS.platform];
  expect(windows).toBeDefined();
  expect(linux).toBeDefined();
  if (windows && linux) {
    expect(windows.cmd).toContain(`--host=${HOSTS[arch]}`);
    expect(linux.cmd.filter((arg) => arg.startsWith("--host="))).toEqual([]);
  }
});

test("the openssl recipe runs OpenSSL's Configure, then installs the libraries and headers alone", () => {
  expect(stepsOf("openssl", LINUX).map((step) => step.cmd)).toEqual([
    ["perl", "./Configure", `--prefix=${PREFIX}`, "--libdir=lib", ...optionsFor(ALPHA, LINUX)],
    ["make", `-j${String(JOBS)}`],
    ["make", "install_dev"],
  ]);
});

test("the meson recipe names MSVC's linker on Windows, which another link.exe on PATH would hide", () => {
  for (const step of stepsOf("meson", WINDOWS)) {
    expect(step.env).toMatchObject({
      CC_LD: `${TOOLCHAIN.root}/link.exe`,
      CXX_LD: `${TOOLCHAIN.root}/link.exe`,
    });
  }
  for (const step of stepsOf("meson", LINUX)) {
    expect(Object.keys(step.env).filter((key) => key.endsWith("_LD"))).toEqual([]);
  }
});

test("the autotools recipe builds in the component's directory of the source, when it names one", () => {
  const { autotools: recipe } = RECIPES;
  if (!recipe) {
    throw new Error("no recipe for autotools");
  }
  const component: Component = {
    build: "autotools",
    directory: "runtime",
    layers: ALPHA.layers,
    license: ALPHA.license,
    name: "runtime",
    options: [],
    optionsBy: {},
    patches: [],
    producer: ALPHA.producer,
    purl: ALPHA.purl,
    sha256: sumOf("3"),
    url: "https://example.org/runtime-{version}.tar.xz",
    version: ALPHA.version,
  };
  const context = contextOf(WINDOWS, component);
  for (const step of recipe(context)) {
    expect(step.cwd).toBe(`${context.source}/runtime`);
  }
  for (const step of stepsOf("autotools", WINDOWS)) {
    expect(step.cwd).toBe(contextOf(WINDOWS).source);
  }
});

test("on Windows the wrappers are found beside the directory built, or in its parent's build-aux", () => {
  const [configure = { cmd: [] }] = stepsOf("autotools", WINDOWS);
  expect(configure.cmd.join("\n")).toContain("for dir in build-aux ../build-aux .");
});
