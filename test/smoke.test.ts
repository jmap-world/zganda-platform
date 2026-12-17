// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { parseSmokeOutput, x11Symbols } from "../src/smoke/smoke";
import { foreignNeeds } from "../src/smoke/needs";
import { layersOfVariant } from "../src/layers";
import { probeOptions } from "../src/smoke/probe";
import { smokeMatrix } from "../src/smoke/matrix";
import { variantById } from "../src/platform";

const IDENTITY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const IMAGE = "ubuntu:24.04@sha256:00";

test("parseSmokeOutput reads one pass and one failure with its reason", () => {
  expect(parseSmokeOutput("ok window\nFAIL pdf: blank\n")).toEqual({
    failed: [{ check: "pdf", reason: "blank" }],
    passed: ["window"],
  });
});

test("parseSmokeOutput reads Windows line ends", () => {
  expect(parseSmokeOutput("ok images\r\nFAIL media: no frame\r\n")).toEqual({
    failed: [{ check: "media", reason: "no frame" }],
    passed: ["images"],
  });
});

test("parseSmokeOutput leaves out lines that are not results", () => {
  expect(parseSmokeOutput("[warning] a message\nok imports\n").passed).toEqual(["imports"]);
});

test("x11Symbols finds xcb and Xlib symbols but not expat's or Qt's own", () => {
  expect(
    x11Symbols(["xcb_connect", "XOpenDisplay", "QXcbWindow", "xkb_keymap_new", "XML_ParserCreate"]),
  ).toEqual(["xcb_connect", "XOpenDisplay"]);
});

test("x11Symbols finds the Xkb extension's functions", () => {
  expect(x11Symbols(["XkbGetMap", "xkb_context_new"])).toEqual(["XkbGetMap"]);
});

/** A platform plan's variant, with every layer of `variant` in its smoke list. */
const variantPlanOf = (variant: string): Record<string, unknown> => ({
  container: IMAGE,
  layers: [],
  runner: "x",
  smoke: layersOfVariant(variantById(variant)).map(({ key, layer }) => ({
    identity: IDENTITY,
    key,
    layer,
  })),
  variant,
});

test("smokeMatrix gives each variant of a platform's plan one job, with its layers in build order", () => {
  const layers = layersOfVariant(variantById("linux-x64-debug")).map(({ key, layer }) => ({
    identity: IDENTITY,
    key,
    layer,
  }));
  const plan = {
    data: [],
    platform: "linux-x64",
    tools: [],
    variants: [variantPlanOf("linux-x64-debug")],
  };
  expect(smokeMatrix(plan)).toEqual([
    { container: IMAGE, layers, runner: "x", variant: "linux-x64-debug" },
  ]);
});

test("smokeMatrix gives a plan with no variant no job", () => {
  expect(smokeMatrix({ data: [], platform: "windows-x64", tools: [], variants: [] })).toEqual([]);
});

test("smokeMatrix refuses a smoke layer without an identity", () => {
  const variant = Object.assign(variantPlanOf("linux-x64-debug"), {
    smoke: [{ key: "all", layer: "fonts" }],
  });
  expect(() => smokeMatrix({ variants: [variant] })).toThrow("identity");
});

test("probeOptions gives macOS the base layer's libintl and gettext programs", () => {
  expect(probeOptions(variantById("macos-arm64-debug"), "/p")).toEqual([
    "-DLibIntl_LIBRARIES=/p/lib/libintl.a;-liconv;-Wl,-framework,CoreFoundation",
    "-DLibIntl_INCLUDE_DIRS=/p/include",
    "-DGETTEXT_MSGFMT_EXECUTABLE=/p/bin/msgfmt",
    "-DGETTEXT_MSGMERGE_EXECUTABLE=/p/bin/msgmerge",
  ]);
});

test("probeOptions gives a Windows debug variant zlib's debug archive", () => {
  expect(probeOptions(variantById("windows-x64-debug"), "C:/p")).toContain(
    "-DZLIB_LIBRARY=C:/p/lib/libzsd.lib",
  );
});

test("probeOptions gives Linux apt's gettext programs and nothing else", () => {
  expect(probeOptions(variantById("linux-arm64-asan"), "/p")).toEqual([
    "-DGETTEXT_MSGFMT_EXECUTABLE=/usr/bin/msgfmt",
    "-DGETTEXT_MSGMERGE_EXECUTABLE=/usr/bin/msgmerge",
  ]);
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
