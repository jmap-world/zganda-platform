// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { parseSmokeOutput, x11Symbols } from "../src/smoke";
import { layersOfVariant } from "../src/layers";
import { probeOptions } from "../src/smoke-probe";
import { smokeMatrix } from "../src/smoke-matrix";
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

/** A plan with an entry for every layer of `variant`, but those named in `without`. */
const planOf = (variant: string, without: readonly string[] = []): Record<string, unknown[]> => {
  const plan: Record<string, unknown[]> = {};
  for (const { key, layer } of layersOfVariant(variantById(variant))) {
    if (!without.includes(layer)) {
      plan[layer] = [{ container: IMAGE, identity: IDENTITY, key, layer, runner: "x", variant }];
    }
  }
  return plan;
};

test("smokeMatrix gives a variant with every layer one job, with its layers in build order", () => {
  const layers = layersOfVariant(variantById("linux-x64-debug")).map(({ key, layer }) => ({
    identity: IDENTITY,
    key,
    layer,
  }));
  expect(smokeMatrix(planOf("linux-x64-debug"))).toEqual([
    { container: IMAGE, layers, runner: "x", variant: "linux-x64-debug" },
  ]);
});

test("smokeMatrix gives no job to a variant that lacks a layer", () => {
  expect(smokeMatrix(planOf("linux-x64-debug", ["qtpdf"]))).toEqual([]);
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

test("smokeMatrix gives no job to an entry built for a whole platform", () => {
  const plan = {
    toolchain: [{ identity: IDENTITY, key: "linux-x64", layer: "toolchain", variant: "" }],
  };
  expect(smokeMatrix(plan)).toEqual([]);
});
