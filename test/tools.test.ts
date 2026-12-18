// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Tool, readEnvironment } from "../src/pins";
import {
  type ToolInstall,
  type ToolStep,
  checkOrder,
  installOf,
  toolsFor,
} from "../src/tool-installs";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));
const ROOT = "/t/tools";
const NONE = 0;
const ONE = 1;
const SHA256_LENGTH = 64;
const NO_STEP: ToolStep = { cmd: [] };

/** The step whose command holds `word`. */
const stepWith = (installed: Readonly<ToolInstall>, word: string): ToolStep =>
  installed.steps.find((step) => step.cmd.includes(word)) ?? NO_STEP;

/** The last two steps of an installation. */
const lastTwo = (installed: Readonly<ToolInstall>): ToolStep[] => {
  const [last = NO_STEP, before = NO_STEP] = installed.steps.toReversed();
  return [before, last];
};

const names = (tools: readonly Tool[]): string[] => tools.map((tool) => tool.name);

const toolNamed = (name: string): Tool => {
  const found = ENV.tools.find((tool) => tool.name === name);
  if (!found) {
    throw new Error(`pins/environment.toml has no [[tool]] ${name}`);
  }
  return found;
};

test("each layer gets the tools of its jobs on its platform, in table order", () => {
  expect(names(toolsFor(ENV.tools, "toolchain", "macos-arm64"))).toEqual(["zstd"]);
  expect(names(toolsFor(ENV.tools, "base", "macos-arm64"))).toEqual(["pkgconf"]);
  expect(names(toolsFor(ENV.tools, "base", "windows-x64"))).toEqual([
    "pkgconf",
    "nasm",
    "msys2",
    "msys2-make",
    "msys2-diffutils",
    "msys2-perl",
  ]);
  expect(names(toolsFor(ENV.tools, "media", "windows-arm64"))).toContain("gas-preprocessor");
  expect(names(toolsFor(ENV.tools, "media", "windows-arm64"))).not.toContain("nasm");
  expect(toolsFor(ENV.tools, "base", "linux-x64")).toHaveLength(NONE);
  expect(toolsFor(ENV.tools, "fonts", "linux-arm64")).toHaveLength(NONE);
});

test("every tool of the table has an installer", () => {
  for (const tool of ENV.tools) {
    expect(() =>
      installOf(tool, {
        archive: "/a.tar.xz",
        msvcLink: "C:/VC/bin/link.exe",
        platform: "windows-x64",
        root: ROOT,
      }),
    ).not.toThrow();
  }
});

test("a tool without an installer is refused", () => {
  const unknown: Tool = {
    jobs: ["base"],
    name: "yasm",
    sha256: "0".repeat(SHA256_LENGTH),
    url: "https://example.org/yasm-{version}.zip",
    version: "1.3.0",
  };
  expect(() =>
    installOf(unknown, { archive: "/a.zip", platform: "windows-x64", root: ROOT }),
  ).toThrow(RefusalError);
});

test("pkgconf is built with Meson and MSVC on Windows, statically, and copied as pkg-config", () => {
  const installed = installOf(toolNamed("pkgconf"), {
    archive: "/c/pkgconf.tar.xz",
    msvcLink: "C:/VC/bin/link.exe",
    platform: "windows-x64",
    root: ROOT,
  });
  expect(installed.path).toEqual([`${ROOT}/pkgconf/bin`]);
  const setup = stepWith(installed, "setup");
  expect(setup.env).toEqual({ CC: "cl", CC_LD: "C:/VC/bin/link.exe" });
  expect(setup.cmd).toContain(`--prefix=${ROOT}/pkgconf`);
  expect(setup.cmd).toContain("--default-library=static");
  const [copy = NO_STEP, clean = NO_STEP] = lastTwo(installed);
  expect(copy.cmd).toEqual([
    "cmake",
    "-E",
    "copy",
    `${ROOT}/pkgconf/bin/pkgconf.exe`,
    `${ROOT}/pkgconf/bin/pkg-config.exe`,
  ]);
  expect(clean.cmd).toEqual(["cmake", "-E", "rm", "-rf", `${ROOT}/.work/pkgconf`]);
});

test("zstd is built with CMake and Xcode's clang into its own directory", () => {
  const installed = installOf(toolNamed("zstd"), {
    archive: "/c/zstd.tar.gz",
    platform: "macos-arm64",
    root: ROOT,
  });
  expect(installed.path).toEqual([`${ROOT}/zstd/bin`]);
  const configure = stepWith(installed, "-S");
  expect(configure.env).toEqual({ CC: "clang" });
  expect(configure.cmd).toContain(`-DCMAKE_INSTALL_PREFIX=${ROOT}/zstd`);
  expect(configure.cmd).toContain("-DZSTD_BUILD_SHARED=OFF");
  expect(stepWith(installed, "--strip-components").cmd).toContain(`${ROOT}/.work/zstd/source`);
});

test("nasm is unpacked with Windows' tar and put on PATH", () => {
  const installed = installOf(toolNamed("nasm"), {
    archive: "/c/nasm.zip",
    platform: "windows-x64",
    root: ROOT,
  });
  expect(installed.path).toEqual([`${ROOT}/nasm`]);
  const [program = ""] = stepWith(installed, "--strip-components").cmd;
  expect(program).toMatch(/\/System32\/tar\.exe$/u);
});

test("MSYS2 is not put on PATH, and its packages are unpacked over its base", () => {
  const context = { archive: "/c/msys2.tar.xz", platform: "windows-arm64", root: ROOT } as const;
  const base = installOf(toolNamed("msys2"), context);
  expect(base.path).toEqual([]);
  expect(base.env).toEqual({
    MSGFMT: `${ROOT}/msys2/msys64/usr/bin/msgfmt.exe`,
    MSGMERGE: `${ROOT}/msys2/msys64/usr/bin/msgmerge.exe`,
    MSYS2_ROOT: `${ROOT}/msys2/msys64`,
  });
  const make = installOf(toolNamed("msys2-make"), {
    archive: "/c/make.pkg.tar.zst",
    platform: context.platform,
    root: ROOT,
  });
  expect(make.steps).toHaveLength(ONE);
  const unpack = stepWith(make, "--use-compress-program");
  expect(unpack.cmd).toContain(`${ROOT}/msys2/msys64`);
  expect(unpack.cmd).toContain(".PKGINFO");
});

test("an MSYS2 package before MSYS2's base is refused", () => {
  expect(() => {
    checkOrder([toolNamed("msys2-make"), toolNamed("msys2")]);
  }).toThrow(RefusalError);
  expect(() => {
    checkOrder([toolNamed("msys2-make")]);
  }).toThrow(RefusalError);
  expect(() => {
    checkOrder([toolNamed("msys2"), toolNamed("msys2-make")]);
  }).not.toThrow();
});
