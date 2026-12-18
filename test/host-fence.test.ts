// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BARE, PREFIX, PYTHON, TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { type BuildContext, RECIPES, type Step } from "../src/recipes";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { type Tool, readEnvironment } from "../src/pins";
import { type ToolStep, installOf } from "../src/tool-installs";
import { cmakeFence, fencedEnv } from "../src/host-fence";
import { describe, expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { file } from "bun";
import { join } from "node:path/posix";
import path from "node:path";

type Build = keyof typeof RECIPES;

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));
const NO_STEP: ToolStep = { cmd: [] };
const NEXT = 1;
const COMPILING: readonly Build[] = ["autotools", "cmake", "configure", "meson"];
const KEPT = "/tools/pkgconf/bin:/usr/bin:/bin";
const INHERITED = [
  "/opt/homebrew/bin",
  "/tools/pkgconf/bin",
  "/opt/homebrew/opt/gnu-tar/libexec/gnubin",
  "/opt/homebrew/sbin/",
  "/usr/bin",
  "/usr/local/opt/curl/bin",
  "/opt/homebrewer/bin",
  "/usr/local",
  "/bin",
  "/usr/local/sbin",
].join(":");
const KEPT_OF_INHERITED = "/tools/pkgconf/bin:/usr/bin:/opt/homebrewer/bin:/bin";
const WINDOWS_PATH = [
  String.raw`D:\mise\installs\python\3.15.2`,
  String.raw`C:\Strawberry\c\bin`,
  String.raw`C:\Windows\system32`,
  "c:/strawberry/perl/site/bin/",
  String.raw`C:\Strawberry\perl\bin`,
  String.raw`C:\StrawberryFields`,
  String.raw`C:\Program Files\Git\cmd`,
].join(";");
const WINDOWS_KEPT = [
  String.raw`D:\mise\installs\python\3.15.2`,
  String.raw`C:\Windows\system32`,
  String.raw`C:\StrawberryFields`,
  String.raw`C:\Program Files\Git\cmd`,
].join(";");

const variantOn = (os: string): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === os);
  if (!found) {
    throw new Error(`VARIANTS has no ${os} variant`);
  }
  return found;
};

/** A variant's context without the Python a macOS CMake build needs. */
const withoutPython = (variant: Variant): BuildContext =>
  Object.assign(globalThis.structuredClone(BARE), {
    flags: flagsOf(variant),
    toolchain: TOOLCHAIN,
    variant,
  });

/** The first step of a recipe, its configure or setup step. */
const firstStep = (build: Build, ctx: BuildContext): Step => {
  const recipe = RECIPES[build];
  if (!recipe) {
    throw new Error(`no ${build} recipe`);
  }
  const [first] = recipe(ctx);
  if (!first) {
    throw new Error(`the ${build} recipe has no steps`);
  }
  return first;
};

/** The value that follows `flag` in a command. */
const after = (cmd: readonly string[], flag: string): string => cmd[cmd.indexOf(flag) + NEXT] ?? "";

const expectRepositoryFile = async (named: string, ending: string): Promise<void> => {
  expect(path.isAbsolute(named)).toBe(true);
  expect(named.replaceAll("\\", "/")).toEndWith(ending);
  expect(await file(named).exists()).toBe(true);
};

const toolNamed = (name: string): Tool => {
  const found = ENV.tools.find((tool) => tool.name === name);
  if (!found) {
    throw new Error(`pins/environment.toml has no [[tool]] ${name}`);
  }
  return found;
};

describe("on macOS", () => {
  const macos = variantOn("macos");

  test("a CMake build loads the fence script and runs the given Python", async () => {
    const { cmd } = firstStep("cmake", contextOf(macos));
    await expectRepositoryFile(after(cmd, "-C"), "/cmake/homebrew-fence.cmake");
    expect(cmd).toContain(`-DPython3_EXECUTABLE=${PYTHON}`);
    expect(cmd).toContain(`-DPython_EXECUTABLE=${PYTHON}`);
  });

  test("a CMake build refuses without the Python to run", () => {
    expect(() => firstStep("cmake", withoutPython(macos))).toThrow(RefusalError);
  });

  test("a Meson build's CMake lookups load the fence through a native file", async () => {
    const { cmd } = firstStep("meson", contextOf(macos));
    await expectRepositoryFile(after(cmd, "--native-file"), "/cmake/homebrew-fence.ini");
  });

  test("every compiling recipe's pkg-config reads the layers below alone", () => {
    for (const build of COMPILING) {
      expect(firstStep(build, contextOf(macos)).env).toMatchObject({
        PKG_CONFIG_LIBDIR: `${PREFIX}/lib/pkgconfig:${PREFIX}/share/pkgconfig`,
      });
    }
  });

  test("the zstd and pkgconf tools are built behind the fence", async () => {
    const context = { archive: "/c/a.tar.gz", platform: "macos-arm64", root: "/t" } as const;
    const zstd = installOf(toolNamed("zstd"), context);
    const configure = zstd.steps.find((step) => step.cmd.includes("-S")) ?? NO_STEP;
    await expectRepositoryFile(after(configure.cmd, "-C"), "/cmake/homebrew-fence.cmake");
    const pkgconf = installOf(toolNamed("pkgconf"), context);
    const setup = pkgconf.steps.find((step) => step.cmd.includes("setup")) ?? NO_STEP;
    await expectRepositoryFile(after(setup.cmd, "--native-file"), "/cmake/homebrew-fence.ini");
  });
});

describe("on macOS, a build step's PATH", () => {
  test("a build step runs with no directory of /opt/homebrew or /usr/local on PATH", () => {
    expect(fencedEnv("macos", { CC: "clang" }, { PATH: INHERITED })).toEqual({
      CC: "clang",
      PATH: KEPT_OF_INHERITED,
    });
  });

  test("a step that sets its own PATH has that PATH fenced", () => {
    const own = { PATH: `/usr/local/bin:${KEPT}` };
    expect(fencedEnv("macos", own, { PATH: "/x" })).toEqual({ PATH: KEPT });
  });

  test("a PATH of another spelling is another variable, and is left alone", () => {
    expect(fencedEnv("macos", { Path: "/usr/local/bin" }, { PATH: KEPT })).toEqual({
      PATH: KEPT,
      Path: "/usr/local/bin",
    });
  });
});

describe("on Windows", () => {
  const windows = variantOn("windows");

  test("a CMake build loads the Strawberry Perl fence, and runs no Python by path", async () => {
    const { cmd } = firstStep("cmake", contextOf(windows));
    await expectRepositoryFile(after(cmd, "-C"), "/cmake/strawberry-fence.cmake");
    expect(cmd.join(" ")).not.toContain("Python");
  });

  test("a build step runs with no directory of Strawberry Perl on PATH, in any spelling", () => {
    expect(fencedEnv("windows", { CC: "cl" }, { Path: WINDOWS_PATH })).toEqual({
      CC: "cl",
      Path: WINDOWS_KEPT,
    });
    expect(fencedEnv("windows", { PATH: WINDOWS_PATH }, { Path: String.raw`C:\x` })).toEqual({
      PATH: WINDOWS_KEPT,
    });
  });

  test("the other builds are not fenced, and pkg-config keeps the system's directories", () => {
    for (const build of COMPILING) {
      const { cmd, env } = firstStep(build, contextOf(windows));
      expect(cmd).not.toContain("--native-file");
      expect(env).not.toHaveProperty("PKG_CONFIG_LIBDIR");
    }
  });
});

describe("on Linux", () => {
  const linux = variantOn("linux");

  test("no build is fenced, and pkg-config keeps the system's directories", () => {
    for (const build of COMPILING) {
      const { cmd, env } = firstStep(build, contextOf(linux));
      expect(cmd).not.toContain("-C");
      expect(cmd).not.toContain("--native-file");
      expect(cmd.join(" ")).not.toContain("Python");
      expect(env).not.toHaveProperty("PKG_CONFIG_LIBDIR");
    }
  });

  test("a build step keeps the PATH it is given", () => {
    expect(fencedEnv("linux", { CC: "cc" }, { PATH: INHERITED })).toEqual({ CC: "cc" });
    expect(fencedEnv("linux", { PATH: INHERITED }, { PATH: KEPT })).toEqual({ PATH: INHERITED });
    expect(cmakeFence("linux")).toEqual([]);
  });
});
