// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readEnvironment, readPins } from "../src/pins";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";

const PINS = await readPins("pins", { forBuild: true });
const ENVIRONMENT = await readEnvironment("pins");

const qtwebengine = (): Component => {
  const found = PINS.find((entry) => entry.name === "qtwebengine");
  if (!found) {
    throw new Error("no component qtwebengine");
  }
  return found;
};

const osOf = (variant: Variant): string => PLATFORMS[variant.platform].os;

/** The sanitizer build of Chromium's part, which only the ASan variants are given. */
const SANITIZER: Readonly<Record<string, readonly string[]>> = {
  asan: ["-DQT_FEATURE_webengine_sanitizer=ON", "-DECM_ENABLE_SANITIZERS=address;undefined"],
};

/** The static C runtime feature, which only Windows is given. */
const STATIC_RUNTIME: Readonly<Record<string, readonly string[]>> = {
  windows: ["-DQT_FEATURE_static_runtime=ON"],
};
const cases = VARIANTS.map((variant) => [variant.id, variant] as const);

/**
 * The `webengine_system_*` features Qt WebEngine 6.140.0's `configure.cmake` defines. Each lets
 * pdfium use a library of the system in place of Chromium's bundled copy. The layer's hook
 * refuses a pinned version that defines one more.
 */
const WEBENGINE_SYSTEM_FEATURES = [
  "zlib",
  "libpng",
  "libjpeg",
  "freetype",
  "harfbuzz",
  "lcms2",
  "libopenjpeg2",
  "libtiff",
  "libwebp",
  "icu",
  "re2",
  "opus",
  "libvpx",
  "snappy",
  "minizip",
  "libxml",
  "libpci",
  "libudev",
  "openh264",
  "ffmpeg",
  "glib",
] as const;

/** The value each system library feature must have: OFF, but for the system's GLib on Linux. */
const wantedFor = (feature: string, variant: Variant): string => {
  if (feature === "glib" && osOf(variant) === "linux") {
    return "ON";
  }
  return "OFF";
};

describe.each(cases)("%s: QtPdf", (_id, variant) => {
  const options = optionsFor(qtwebengine(), variant);

  test("Qt WebEngine's source builds QtPdf and QtPdfQuick, not WebEngine or the widgets", () => {
    for (const wanted of [
      "-DFEATURE_qtwebengine_build=OFF",
      "-DFEATURE_qtpdf_build=ON",
      "-DFEATURE_qtpdf_quick_build=ON",
      "-DFEATURE_qtpdf_widgets_build=OFF",
    ]) {
      expect(options).toContain(wanted);
    }
  });

  test("pdfium uses Chromium's bundled libraries, and on Linux the system's GLib", () => {
    for (const feature of WEBENGINE_SYSTEM_FEATURES) {
      const name = `-DFEATURE_webengine_system_${feature}`;
      const set = options.filter((option) => option.startsWith(`${name}=`));
      expect(set).toEqual([`${name}=${wantedFor(feature, variant)}`]);
    }
  });

  test("Windows alone is given the static C runtime feature, once", () => {
    const given = options.filter((option) => option.startsWith("-DQT_FEATURE_static_runtime="));
    expect(given).toEqual([...(STATIC_RUNTIME[osOf(variant)] ?? [])]);
  });

  test("the ASan variants alone build Chromium's part as a sanitizer build", () => {
    const given = options.filter(
      (option) =>
        option.includes("webengine_sanitizer") || option.includes("ECM_ENABLE_SANITIZERS"),
    );
    expect(given).toEqual([...(SANITIZER[variant.kind] ?? [])]);
  });

  test("the jumbo build stays on, as Qt WebEngine has it by default", () => {
    expect(options.filter((option) => option.includes("webengine_jumbo_build"))).toEqual([]);
  });
});

describe("QtPdf's build", () => {
  test("installs neither Node.js nor html5lib: QtPdf needs neither", () => {
    const names = [...ENVIRONMENT.tools, ...ENVIRONMENT.apt].map((entry) => entry.name);
    for (const name of names) {
      expect(name.toLowerCase()).not.toMatch(/^node|html5lib/u);
    }
  });

  test("keeps the static release C runtime in Chromium's debug build", () => {
    expect(qtwebengine().patches.map((patch) => patch.file)).toEqual([
      "patches/qtwebengine/0001-use-the-release-c-runtime-in-every-configuration.patch",
    ]);
  });

  test("is Qt WebEngine's, alone in the qtpdf layer, on every platform", () => {
    for (const platform of new Set(VARIANTS.map((variant) => variant.platform))) {
      const names = componentsOf("qtpdf", platform, PINS).map((entry) => entry.name);
      expect(names).toEqual(["qtwebengine"]);
    }
  });
});
