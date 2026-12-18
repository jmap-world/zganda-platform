// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>
import { type Environment, type Tool, readEnvironment } from "../src/pins";
import { type HostView, checkTools, namesFor, providesOf } from "../src/tool-checks";
import { checkHost, checkXcode, pythonWith } from "../src/host-checks";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { expectRefusal } from "./pins-support";
import { join } from "node:path/posix";
import { toolsFor } from "../src/tool-installs";

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));
const NO_TOOLS: Environment = {
  apt: ENV.apt,
  linuxContainer: ENV.linuxContainer,
  msvc: ENV.msvc,
  schemas: ENV.schemas,
  sourceDateEpoch: ENV.sourceDateEpoch,
  tools: [],
  xcode: ENV.xcode,
};
const MAC_ROOT = "/opt/zp/tools";
const WINDOWS_ROOT = "D:/zp/tools";
const SHA256_LENGTH = 64;

test("the pinned Xcode passes", () => {
  expect(() => {
    checkXcode("Xcode 26.6\nBuild version 17F43\n", "26.6");
  }).not.toThrow();
});

test("another Xcode is refused, naming both", () => {
  expect(() => {
    checkXcode("Xcode 26.5\nBuild version 17E5\n", "26.6");
  }).toThrow(/Xcode 26\.5.*Xcode 26\.6/u);
  expect(() => {
    checkXcode("Xcode 26.6.1\nBuild version 17F50\n", "26.6");
  }).toThrow(RefusalError);
});

/**
 * A machine whose files are `files`, with PATH and variables as given. Its file names are in one
 * case, as on Windows.
 */
const hostWith = (
  files: readonly string[],
  view: Readonly<{ path: readonly string[]; env?: Readonly<Record<string, string>> }>,
): HostView => ({
  env: view.env ?? {},
  exists: async (name: string): Promise<boolean> => {
    await Promise.resolve();
    return files.some((known) => known.toLowerCase() === name.toLowerCase());
  },
  path: view.path,
});

/** Every file the tools of a layer leave under a root. */
const installedFiles = (
  tools: readonly Tool[],
  root: string,
  platform: "macos-arm64" | "windows-x64",
): string[] =>
  tools.flatMap((tool) => providesOf(tool, { platform, root }).files.map((entry) => entry.file));

const MAC_TOOLCHAIN = toolsFor(ENV.tools, "toolchain", "macos-arm64");
const WINDOWS_BASE = toolsFor(ENV.tools, "base", "windows-x64");
const WINDOWS_PATH = [
  `${WINDOWS_ROOT}/pkgconf/bin`,
  `${WINDOWS_ROOT}/nasm`,
  "C:/Strawberry/perl/bin",
];
const WINDOWS_ENV = {
  MSGFMT: String.raw`D:\zp\tools\msys2\msys64\usr\bin\msgfmt.exe`,
  MSGMERGE: String.raw`D:\zp\tools\msys2\msys64\usr\bin\msgmerge.exe`,
  MSYS2_ROOT: String.raw`D:\zp\tools\msys2\msys64`,
};

const BATCH_ENV = {
  MSGFMT: WINDOWS_ENV.MSGFMT,
  MSGMERGE: WINDOWS_ENV.MSGMERGE,
  MSYS2_ROOT: WINDOWS_ENV.MSYS2_ROOT,
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
};
const NO_BATCH_ENV = {
  MSGFMT: WINDOWS_ENV.MSGFMT,
  MSGMERGE: WINDOWS_ENV.MSGMERGE,
  MSYS2_ROOT: WINDOWS_ENV.MSYS2_ROOT,
  PATHEXT: ".COM;.EXE",
};

const OTHER_MSGFMT = {
  MSGFMT: "C:/gettext/bin/msgfmt.exe",
  MSGMERGE: WINDOWS_ENV.MSGMERGE,
  MSYS2_ROOT: WINDOWS_ENV.MSYS2_ROOT,
};
const OTHER_MSYS2 = {
  MSGFMT: WINDOWS_ENV.MSGFMT,
  MSGMERGE: WINDOWS_ENV.MSGMERGE,
  MSYS2_ROOT: "C:/msys64",
};

test("tools installed under the root and first on PATH pass", async () => {
  const files = installedFiles(MAC_TOOLCHAIN, MAC_ROOT, "macos-arm64");
  await checkTools(
    MAC_TOOLCHAIN,
    { platform: "macos-arm64", root: MAC_ROOT },
    hostWith(files, { path: [`${MAC_ROOT}/zstd/bin`, "/usr/bin"] }),
  );
  const windows = installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64");
  await checkTools(
    WINDOWS_BASE,
    { platform: "windows-x64", root: WINDOWS_ROOT },
    hostWith([...windows, "C:/Strawberry/perl/bin/pkg-config.exe"], {
      env: WINDOWS_ENV,
      path: WINDOWS_PATH.map((dir) => dir.replaceAll("/", "\\").toUpperCase()),
    }),
  );
});

test("a tool that is not installed is refused, naming it", async () => {
  await expectRefusal(
    checkTools(
      MAC_TOOLCHAIN,
      { platform: "macos-arm64", root: MAC_ROOT },
      hostWith([], { path: [`${MAC_ROOT}/zstd/bin`] }),
    ),
    ["zstd", `${MAC_ROOT}/zstd/bin/zstd`],
  );
});

test("a tool that another copy hides on PATH is refused, naming both places", async () => {
  const files = [
    ...installedFiles(MAC_TOOLCHAIN, MAC_ROOT, "macos-arm64"),
    "/opt/homebrew/bin/zstd",
  ];
  await expectRefusal(
    checkTools(
      MAC_TOOLCHAIN,
      { platform: "macos-arm64", root: MAC_ROOT },
      hostWith(files, { path: ["/opt/homebrew/bin", `${MAC_ROOT}/zstd/bin`] }),
    ),
    ["/opt/homebrew/bin", `${MAC_ROOT}/zstd/bin`],
  );
});

test("a MSGFMT other than the pinned MSYS2's msgfmt is refused", async () => {
  const files = installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64");
  await expectRefusal(
    checkTools(
      WINDOWS_BASE,
      { platform: "windows-x64", root: WINDOWS_ROOT },
      hostWith(files, {
        env: OTHER_MSGFMT,
        path: WINDOWS_PATH,
      }),
    ),
    ["MSGFMT", "C:/gettext/bin/msgfmt.exe"],
  );
});

test("an MSYS2_ROOT other than the tools root's MSYS2 is refused", async () => {
  const files = installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64");
  await expectRefusal(
    checkTools(
      WINDOWS_BASE,
      { platform: "windows-x64", root: WINDOWS_ROOT },
      hostWith(files, {
        env: OTHER_MSYS2,
        path: WINDOWS_PATH,
      }),
    ),
    ["MSYS2_ROOT", "C:/msys64"],
  );
});

test("an MSYS2 package without a known program is refused", () => {
  const unknown: Tool = {
    jobs: ["base"],
    name: "msys2-sed",
    sha256: "0".repeat(SHA256_LENGTH),
    url: "https://example.org/sed",
    version: "4.9",
  };
  expect(() => providesOf(unknown, { platform: "windows-x64", root: WINDOWS_ROOT })).toThrow(
    RefusalError,
  );
});

test("on Windows, a batch file that hides the tool's program through PATHEXT is refused", async () => {
  const files = [
    ...installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64"),
    "C:/Strawberry/perl/bin/pkg-config.bat",
  ];
  const path = ["C:/Strawberry/perl/bin", ...WINDOWS_PATH];
  await expectRefusal(
    checkTools(
      WINDOWS_BASE,
      { platform: "windows-x64", root: WINDOWS_ROOT },
      hostWith(files, {
        env: BATCH_ENV,
        path,
      }),
    ),
    ["pkg-config.exe", "C:/Strawberry/perl/bin"],
  );
});

test("on Windows, a file whose extension PATHEXT does not list does not hide the program", async () => {
  const files = [
    ...installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64"),
    "C:/Strawberry/perl/bin/pkg-config.bat",
  ];
  const path = ["C:/Strawberry/perl/bin", ...WINDOWS_PATH];
  await checkTools(
    WINDOWS_BASE,
    { platform: "windows-x64", root: WINDOWS_ROOT },
    hostWith(files, { env: NO_BATCH_ENV, path }),
  );
});

test("a layer built without a variant that has tools is refused, not skipped", async () => {
  await expectRefusal(checkHost("base", ENV), ["without a variant", "[[tool]]"]);
  await checkHost("kde", NO_TOOLS);
});

test("on Windows, a name without an extension is tried with each of PATHEXT's", () => {
  expect(namesFor("pkg-config", "windows-x64", ".COM;.EXE;.BAT")).toEqual([
    "pkg-config",
    "pkg-config.COM",
    "pkg-config.EXE",
    "pkg-config.BAT",
  ]);
});

test("a PATHEXT entry without its dot is read as if it had one, and empty ones are dropped", () => {
  expect(namesFor("nasm", "windows-x64", "EXE;;.cmd; ")).toEqual(["nasm", "nasm.EXE", "nasm.cmd"]);
  expect(namesFor("nasm.exe", "windows-x64", "EXE;BAT")).toEqual([
    "nasm.exe",
    "nasm.EXE",
    "nasm.BAT",
  ]);
});

test("a name with an extension PATHEXT does not list, or on another system, is tried as it is", () => {
  expect(namesFor("gas-preprocessor.pl", "windows-x64", ".COM;.EXE")).toEqual([
    "gas-preprocessor.pl",
  ]);
  expect(namesFor("zstd", "macos-arm64", ".EXE")).toEqual(["zstd"]);
});

const DOTLESS_ENV = {
  MSGFMT: WINDOWS_ENV.MSGFMT,
  MSGMERGE: WINDOWS_ENV.MSGMERGE,
  MSYS2_ROOT: WINDOWS_ENV.MSYS2_ROOT,
  PATHEXT: "EXE;BAT",
};

test("a PATHEXT without dots still finds the batch file that hides the program", async () => {
  const files = [
    ...installedFiles(WINDOWS_BASE, WINDOWS_ROOT, "windows-x64"),
    "C:/Strawberry/perl/bin/pkg-config.bat",
  ];
  const path = ["C:/Strawberry/perl/bin", ...WINDOWS_PATH];
  await expectRefusal(
    checkTools(
      WINDOWS_BASE,
      { platform: "windows-x64", root: WINDOWS_ROOT },
      hostWith(files, { env: DOTLESS_ENV, path }),
    ),
    ["pkg-config.exe", "C:/Strawberry/perl/bin"],
  );
});

const MISE_PYTHON = "/mise/bin/python3";
const searchesNothing = (): string => {
  throw new Error("PATH is not searched");
};

test("a macOS build runs the python3 that PATH finds first", () => {
  const asked: string[] = [];
  const finds = (name: string): string => {
    asked.push(name);
    return MISE_PYTHON;
  };
  expect(pythonWith(finds)("macos-arm64")).toEqual({ python: MISE_PYTHON });
  expect(asked).toEqual(["python3"]);
});

/** Finds each program in mise's directory, as Windows writes it. */
const findsInMise = (name: string): string => ["D:", "mise", `${name}.exe`].join("\\");

test("a Windows build runs the python that PATH finds first, with forward slashes", () => {
  expect(pythonWith(findsInMise)("windows-arm64")).toEqual({ python: "D:/mise/python.exe" });
});

test("Linux builds are given no Python", () => {
  expect(pythonWith(searchesNothing)("linux-x64")).toEqual({});
});
