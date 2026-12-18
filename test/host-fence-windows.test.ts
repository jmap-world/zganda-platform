// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PYTHON, contextOf } from "./recipe-support";
import { type Tool, readEnvironment } from "../src/pins";
import { VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { fencedEnv, stepEnvWith } from "../src/host-fence";
import { RECIPES } from "../src/recipes";
import { file } from "bun";
import { installOf } from "../src/tool-installs";
import { join } from "node:path/posix";

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));
const NEXT = 1;
const TOOLS = "D:/zp/tools";
/** A trailing backslash, which ends no raw string. */
const SLASH = "\\";

/** The directories of PATH a Windows runner's build step starts with, after vcvarsall.bat. */
const RUNNER_PATH = [
  String.raw`D:\zp\tools\pkgconf\bin`,
  String.raw`C:\Program Files\Git\mingw64\bin`,
  String.raw`C:\Program Files\Git\usr\bin`,
  String.raw`D:\a\_temp\msvc\install\VC\Tools\MSVC\14.52.37025\bin\HostX64\x64`,
  String.raw`C:\Program Files (x86)\Microsoft SDKs\Windows\v10.0A\bin\NETFX 4.8.1 Tools\x64` +
    SLASH,
  String.raw`C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\\x64`,
  String.raw`C:\Windows\Microsoft.NET\Framework64\v4.0.30319`,
  String.raw`D:\a\_temp\msvc\install\Common7\IDE` + SLASH,
  String.raw`C:\Program Files\PowerShell\7`,
  "D:/mise/installs/aqua-kitware-c-make/4.5.1/cmake-4.5.1-windows-x86_64/bin",
  String.raw`D:\mise\installs\python\3.15.2`,
  String.raw`C:\Users\runneradmin\.cargo\bin`,
  String.raw`D:\mise\shims`,
  String.raw`C:\vcpkg`,
  String.raw`C:\tools\zstd`,
  String.raw`C:\mingw64\bin`,
  String.raw`C:\Program Files\Git\bin`,
  String.raw`C:\hostedtoolcache\windows\go\1.26.12\x64\bin`,
  String.raw`C:\hostedtoolcache\windows\Python\3.12.10\x64`,
  String.raw`C:\hostedtoolcache\windows\Ruby\3.3.14\x64\bin`,
  String.raw`C:\Program Files\OpenSSL\bin`,
  String.raw`C:\Program Files\ImageMagick-7.1.2-Q16-HDRI`,
  String.raw`C:\ProgramData\Chocolatey\bin`,
  String.raw`C:\Windows\system32`,
  String.raw`C:\Windows`,
  String.raw`C:\Program Files (x86)\Windows Kits\10\Windows Performance Toolkit` + SLASH,
  String.raw`C:\Program Files\CMake\bin`,
  String.raw`C:\Strawberry\c\bin`,
  String.raw`C:\Strawberry\perl\bin`,
  String.raw`C:\Program Files\LLVM\bin`,
  String.raw`C:\Program Files\Git\cmd`,
  String.raw`C:\Program Files\Git\ucrt64\bin`,
  String.raw`c:\tools\php`,
  String.raw`C:\Users\runneradmin\AppData\Local\Microsoft\WindowsApps`,
].join(";");

/** What stays: the tools, MSVC, the Windows SDK, mise's tools and Windows itself. */
const KEPT = [
  String.raw`D:\zp\tools\pkgconf\bin`,
  String.raw`D:\a\_temp\msvc\install\VC\Tools\MSVC\14.52.37025\bin\HostX64\x64`,
  String.raw`C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\\x64`,
  String.raw`C:\Windows\Microsoft.NET\Framework64\v4.0.30319`,
  String.raw`D:\a\_temp\msvc\install\Common7\IDE` + SLASH,
  "D:/mise/installs/aqua-kitware-c-make/4.5.1/cmake-4.5.1-windows-x86_64/bin",
  String.raw`D:\mise\installs\python\3.15.2`,
  String.raw`D:\mise\shims`,
  String.raw`C:\Windows\system32`,
  String.raw`C:\Windows`,
  String.raw`C:\Program Files (x86)\Windows Kits\10\Windows Performance Toolkit` + SLASH,
].join(";");

/** The variables vcvarsall.bat, mise's action and Windows itself set, which name what stays. */
const RUNNER_ENV = {
  MISE_DATA_DIR: String.raw`D:\mise`,
  Path: RUNNER_PATH,
  SystemRoot: String.raw`C:\Windows`,
  VSINSTALLDIR: String.raw`D:\a\_temp\msvc\install` + SLASH,
  WindowsSdkDir: String.raw`C:\Program Files (x86)\Windows Kits\10` + SLASH,
};

const windows = ((): Variant => {
  const found = VARIANTS.find((variant) => variant.platform === "windows-x64");
  if (!found) {
    throw new Error("VARIANTS has no windows-x64 variant");
  }
  return found;
})();

const firstCommand = (build: keyof typeof RECIPES): readonly string[] => {
  const recipe = RECIPES[build];
  if (!recipe) {
    throw new Error(`no ${build} recipe`);
  }
  const [first = { cmd: [] }] = recipe(contextOf(windows));
  return first.cmd;
};

const after = (cmd: readonly string[], flag: string): string => cmd[cmd.indexOf(flag) + NEXT] ?? "";

const toolNamed = (name: string): Tool => {
  const found = ENV.tools.find((tool) => tool.name === name);
  if (!found) {
    throw new Error(`pins/environment.toml has no [[tool]] ${name}`);
  }
  return found;
};

describe("a Windows build step's PATH", () => {
  test("holds only the tools, MSVC, the Windows SDK, mise's tools and Windows", () => {
    expect(fencedEnv("windows", { CC: "cl" }, { env: RUNNER_ENV, kept: [TOOLS] })).toEqual({
      CC: "cl",
      Path: KEPT,
    });
  });

  test("keeps a directory the step names, such as git's", () => {
    const git = String.raw`C:\Program Files\Git\cmd`;
    const { Path: path = "" } = fencedEnv("windows", {}, { env: RUNNER_ENV, kept: [TOOLS, git] });
    expect(path.split(";")).toContain(git);
  });

  test("is made from the step's own PATH when it sets one, in any spelling", () => {
    const own = { PATH: String.raw`C:\Strawberry\c\bin;C:\Windows\system32` };
    expect(fencedEnv("windows", own, { env: RUNNER_ENV })).toEqual({
      PATH: String.raw`C:\Windows\system32`,
    });
  });

  test("keeps mise's default directory when mise's action named none", () => {
    const local = String.raw`C:\Users\me\AppData\Local`;
    const env = { LOCALAPPDATA: local, PATH: String.raw`${local}\mise\shims;C:\vcpkg` };
    expect(fencedEnv("windows", {}, { env })).toEqual({ PATH: String.raw`${local}\mise\shims` });
  });
});

describe("a Windows build step that runs a program of the build machine", () => {
  const where: Readonly<Record<string, string>> = {
    cargo: String.raw`C:\Users\runneradmin\.cargo\bin\cargo.exe`,
    git: String.raw`C:\Program Files\Git\cmd\git.exe`,
  };
  const find = (program: string): string | undefined => where[program];

  test("keeps the directory PATH finds it in, and the tools' root", () => {
    const fenced = stepEnvWith("windows-x64", RUNNER_ENV, find);
    const { Path: path = "" } = fenced({}, ["git", "cargo"]);
    expect(path.split(";")).toContain(String.raw`C:\Program Files\Git\cmd`);
    expect(path.split(";")).toContain(String.raw`C:\Users\runneradmin\.cargo\bin`);
    expect(path.split(";")).toContain(String.raw`D:\zp\tools\pkgconf\bin`);
    expect(path.split(";")).not.toContain(String.raw`C:\Program Files\Git\usr\bin`);
  });

  test("keeps nothing more for a program PATH does not find", () => {
    const fenced = stepEnvWith("windows-x64", RUNNER_ENV, find);
    expect(fenced({}, ["gh"])).toEqual({ Path: KEPT });
  });
});

describe("a Windows build", () => {
  test("loads the Windows fence into CMake, and runs mise's Python by path", async () => {
    const cmd = firstCommand("cmake");
    const script = after(cmd, "-C");
    expect(script.replaceAll("\\", "/")).toEndWith("/cmake/windows-fence.cmake");
    expect(await file(script).exists()).toBe(true);
    expect(cmd).toContain(`-DPython3_EXECUTABLE=${PYTHON}`);
    expect(cmd).toContain(`-DPython_EXECUTABLE=${PYTHON}`);
  });

  test("loads the same fence into Meson's CMake lookups, through a native file", async () => {
    const native = after(firstCommand("meson"), "--native-file");
    expect(native.replaceAll("\\", "/")).toEndWith("/cmake/windows-fence.ini");
    expect(await file(native).exists()).toBe(true);
  });

  test("unpacks MSYS2's packages with MSYS2's own zstd, by its path", () => {
    const context = {
      archive: "/c/make.pkg.tar.zst",
      platform: "windows-x64",
      root: TOOLS,
    } as const;
    const [unpack = { cmd: [] }] = installOf(toolNamed("msys2-make"), context).steps;
    expect(unpack.cmd).toContain(`${TOOLS}/msys2/msys64/usr/bin/zstd.exe -d`);
  });
});
