// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { SMOKE_DIR, qmakeCheckCommand } from "../src/smoke/build";
import { expect, test } from "bun:test";
import { parseSmokeOutput, relay } from "../src/smoke/output";
import { RefusalError } from "../src/lib";
import { cmakeFence } from "../src/host-fence";
import { existsSync } from "node:fs";
import { foreignNeeds } from "../src/smoke/needs";
import { probeOptions } from "../src/smoke/probe";
import { toolchainOf } from "../src/toolchain";
import { variantById } from "../src/platform";
import { x11Symbols } from "../src/smoke/smoke";

test("SMOKE_DIR is a path native tools open: the smoke crate's manifest is found there", () => {
  expect(existsSync(`${SMOKE_DIR}/Cargo.toml`)).toBe(true);
});

test("the qmake check is a locked cargo run of a crate of the smoke workspace", () => {
  const command = qmakeCheckCommand(variantById("windows-arm64-debug"), "M/Cargo.toml", "T");
  expect(command.join(" ")).toStartWith("cargo run --locked ");
  expect(command).toContain("smoke-qmake-check");
  expect(existsSync(`${SMOKE_DIR}/qmake-check/Cargo.toml`)).toBe(true);
});

test("the qmake check of an optimised variant shares the program's profile and target directory", () => {
  const command = qmakeCheckCommand(
    variantById("macos-arm64-release-apple-m1"),
    "M/Cargo.toml",
    "T",
  );
  expect(command).toContain("--release");
  expect(command.join(" ")).toContain("--manifest-path M/Cargo.toml --target-dir T");
});

test("parseSmokeOutput reads one pass and one failure with its reason", () => {
  expect(parseSmokeOutput("ok window\nFAIL pdf: blank\ndone\n")).toEqual({
    failed: [{ check: "pdf", reason: "blank" }],
    passed: ["window"],
  });
});

test("parseSmokeOutput reads Windows line ends", () => {
  expect(parseSmokeOutput("ok images\r\nFAIL media: no frame\r\ndone\r\n")).toEqual({
    failed: [{ check: "media", reason: "no frame" }],
    passed: ["images"],
  });
});

test("parseSmokeOutput leaves out lines that are not results", () => {
  expect(parseSmokeOutput("[warning] a message\nok imports\n").passed).toEqual(["imports"]);
});

test("parseSmokeOutput names the file and the whole status of a crash", () => {
  const printed = [
    "run imports",
    "ok imports",
    "run images",
    "run images: image.png",
    "run images: image.jpg",
    "ended exit code: 0xc0000005",
  ].join("\r\n");
  expect(parseSmokeOutput(printed)).toEqual({
    failed: [
      {
        check: "images",
        reason: "the program ended with exit code: 0xc0000005 while it decoded image.jpg",
      },
    ],
    passed: ["imports"],
  });
});

test("parseSmokeOutput names no file when the check that crashed decodes none", () => {
  const printed = "run images: image.svg\nok images\nrun pdf\nended signal: 11 (SIGSEGV)\n";
  expect(parseSmokeOutput(printed).failed).toEqual([
    {
      check: "pdf",
      reason: "the program ended with signal: 11 (SIGSEGV) before the check had finished",
    },
  ]);
});

test("parseSmokeOutput fails the whole run when the program ends before any check", () => {
  expect(parseSmokeOutput("ended exit code: 0xc0000135\n").failed).toEqual([
    {
      check: "all",
      reason: "the program ended with exit code: 0xc0000135 before every check had run",
    },
  ]);
});

test("parseSmokeOutput fails a check that has no result, though the program exited by itself", () => {
  const printed = "run window\nok window\nrun images\nrun images: image.png\n";
  expect(parseSmokeOutput(printed)).toEqual({
    failed: [{ check: "images", reason: "the program ended while it decoded image.png" }],
    passed: ["window"],
  });
});

test("parseSmokeOutput fails a program that stopped between two checks", () => {
  expect(parseSmokeOutput("run window\nok window\n").failed).toEqual([
    { check: "all", reason: "the program ended before every check had run" },
  ]);
});

test("parseSmokeOutput fails a program that printed nothing, or ran no check", () => {
  expect(parseSmokeOutput("").failed).toEqual([
    { check: "all", reason: "the program ended before every check had run" },
  ]);
  expect(parseSmokeOutput("done\n").failed).toEqual([
    { check: "all", reason: "the program ran no check" },
  ]);
});

test("parseSmokeOutput blames no check for a crash after the last one", () => {
  const printed = "run plugins\nok plugins\ndone\nended exit code: 0xc0000005\n";
  expect(parseSmokeOutput(printed)).toEqual({
    failed: [
      { check: "all", reason: "the program ended with exit code: 0xc0000005 after the checks" },
    ],
    passed: ["plugins"],
  });
});

test("relay passes output on before the program prints more, and returns all of it", async () => {
  const written: string[] = [];
  const seen: string[][] = [];
  const program = async function* program(): AsyncGenerator<string> {
    yield "run images\n";
    await Promise.resolve();
    seen.push([...written]);
    yield "ok images\n";
  };
  const all = await relay(program(), (text) => written.push(text));
  expect(seen).toEqual([["run images\n"]]);
  expect(all).toBe("run images\nok images\n");
});

test("x11Symbols finds xcb and Xlib symbols but not expat's or Qt's own", () => {
  expect(
    x11Symbols(["xcb_connect", "XOpenDisplay", "QXcbWindow", "xkb_keymap_new", "XML_ParserCreate"]),
  ).toEqual(["xcb_connect", "XOpenDisplay"]);
});

test("x11Symbols finds the Xkb extension's functions", () => {
  expect(x11Symbols(["XkbGetMap", "xkb_context_new"])).toEqual(["XkbGetMap"]);
});

const PROBE_PYTHON = "/mise/python3";
const MACOS_TOOLCHAIN = toolchainOf("/p", "macos-arm64");
const MSVC_LIB = "C:/msvc/bin/lib.exe";
const MSVC_TOOLCHAIN = { ar: MSVC_LIB, ranlib: MSVC_LIB };
const MACOS_TOOLS = { python: PROBE_PYTHON, toolchain: MACOS_TOOLCHAIN };
const MSVC_TOOLS = { python: PROBE_PYTHON, toolchain: MSVC_TOOLCHAIN };

test("probeOptions gives macOS the Homebrew fence, the toolchain's archiver, mise's Python, and libintl and gettext", () => {
  expect(probeOptions(variantById("macos-arm64-debug"), "/p", MACOS_TOOLS)).toEqual([
    ...cmakeFence("macos"),
    "-DCMAKE_AR=/p/toolchain/bin/llvm-ar",
    "-DCMAKE_RANLIB=/p/toolchain/bin/llvm-ranlib",
    `-DPython3_EXECUTABLE=${PROBE_PYTHON}`,
    `-DPython_EXECUTABLE=${PROBE_PYTHON}`,
    "-DLibIntl_LIBRARIES=/p/lib/libintl.a;-liconv;-Wl,-framework,CoreFoundation",
    "-DLibIntl_INCLUDE_DIRS=/p/include",
    "-DGETTEXT_MSGFMT_EXECUTABLE=/p/bin/msgfmt",
    "-DGETTEXT_MSGMERGE_EXECUTABLE=/p/bin/msgmerge",
  ]);
});

test("probeOptions gives a release variant's probe the archiver that indexes ThinLTO bitcode", () => {
  const options = probeOptions(variantById("macos-arm64-release-apple-m1"), "/p", MACOS_TOOLS);
  expect(options).toContain("-DCMAKE_AR=/p/toolchain/bin/llvm-ar");
  expect(options).toContain("-DCMAKE_RANLIB=/p/toolchain/bin/llvm-ranlib");
});

test("probeOptions gives a Windows debug variant zlib's debug archive", () => {
  expect(probeOptions(variantById("windows-x64-debug"), "C:/p", MSVC_TOOLS)).toContain(
    "-DZLIB_LIBRARY=C:/p/lib/libzsd.lib",
  );
});

test("probeOptions gives a Windows probe MSVC's lib as its archiver", () => {
  const options = probeOptions(variantById("windows-arm64-release-armv8.2-a"), "C:/p", MSVC_TOOLS);
  expect(options).toContain(`-DCMAKE_AR=${MSVC_LIB}`);
  expect(options).toContain(`-DCMAKE_RANLIB=${MSVC_LIB}`);
});

test("probeOptions loads the Windows fence, and names mise's Python", () => {
  const options = probeOptions(variantById("windows-x64-debug"), "C:/p", MSVC_TOOLS);
  const [flag = "", script = ""] = options;
  expect([flag, script]).toEqual(cmakeFence("windows"));
  expect(script).toEndWith("windows-fence.cmake");
  expect(options).toContain(`-DPython3_EXECUTABLE=${PROBE_PYTHON}`);
});

test("probeOptions refuses a macOS or Windows probe without mise's Python", () => {
  expect(() =>
    probeOptions(variantById("macos-arm64-debug"), "/p", {
      toolchain: MACOS_TOOLCHAIN,
    }),
  ).toThrow(RefusalError);
  expect(() =>
    probeOptions(variantById("windows-x64-debug"), "C:/p", {
      toolchain: MSVC_TOOLCHAIN,
    }),
  ).toThrow(RefusalError);
});

const NO_PLACES = { layerLibraries: new Set<string>(), system32: new Set<string>() };

test("foreignNeeds accepts macOS's own libraries and frameworks", () => {
  const found = [
    "/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit",
    "/usr/lib/libSystem.B.dylib",
  ];
  expect(foreignNeeds(found, "macos", NO_PLACES)).toEqual([]);
});

test("foreignNeeds refuses a macOS library outside the system's directories", () => {
  expect(
    foreignNeeds(["@rpath/libQt6Core.dylib", "/opt/homebrew/lib/libz.1.dylib"], "macos", NO_PLACES),
  ).toEqual([
    "@rpath/libQt6Core.dylib (not under /System/Library or /usr/lib)",
    "/opt/homebrew/lib/libz.1.dylib (not under /System/Library or /usr/lib)",
  ]);
});

test("foreignNeeds accepts Windows API sets and DLLs of System32", () => {
  const places = { layerLibraries: new Set<string>(), system32: new Set(["KERNEL32.dll"]) };
  expect(
    foreignNeeds(["KERNEL32.dll", "api-ms-win-crt-runtime-l1-1-0.dll"], "windows", places),
  ).toEqual([]);
});

test("foreignNeeds refuses a Windows DLL outside System32 and one the layers hold", () => {
  const places = { layerLibraries: new Set(["icuuc78.dll"]), system32: new Set(["ICUUC78.dll"]) };
  expect(foreignNeeds(["Qt6Core.dll", "ICUUC78.dll"], "windows", places)).toEqual([
    "Qt6Core.dll (not in System32)",
    "ICUUC78.dll (from the layers)",
  ]);
});
