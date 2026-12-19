// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readEnvironment, readPins } from "../src/pins";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { basename } from "node:path/posix";
import { sha256File } from "../src/lib";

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

/**
 * QtPdf's own static C runtime feature, which only Windows is given: it gives Chromium's objects
 * the static runtime. Qt's `static_runtime` is never given, since Qt would then build QtPdf's own
 * objects with the debug runtime in a debug variant.
 */
const STATIC_RUNTIME: Readonly<Record<string, readonly string[]>> = {
  windows: ["-DQT_FEATURE_pdf_static_runtime=ON"],
};
const cases = VARIANTS.map((variant) => [variant.id, variant] as const);

/**
 * The `webengine_system_*` features the pinned Qt WebEngine's `configure.cmake` defines. Each lets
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

  test("gn's toolchains are given the variant's compile flags", () => {
    expect(options).toContain("-DQT_FEATURE_webengine_pass_extra_cmake_flags=ON");
  });

  test("Windows alone is given QtPdf's static C runtime feature, once, and not Qt's", () => {
    const given = options.filter((option) =>
      /^-DQT_FEATURE_(?:pdf_)?static_runtime=/u.test(option),
    );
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

  test("is Qt WebEngine's, alone in the qtpdf layer, on every platform", () => {
    for (const platform of new Set(VARIANTS.map((variant) => variant.platform))) {
      const names = componentsOf("qtpdf", platform, PINS).map((entry) => entry.name);
      expect(names).toEqual(["qtwebengine"]);
    }
  });
});

/** Qt WebEngine's patches, in the order they apply. */
const PATCHES = [
  "0001-use-the-release-c-runtime-in-every-configuration.patch",
  "0002-append-the-invokers-flags-to-every-msvc-compile.patch",
  "0003-pass-the-extra-cmake-flags-to-the-msvc-toolchains.patch",
  "0004-give-the-extra-cmake-flags-to-the-target-toolchain-alone.patch",
  "0005-accept-llvm-clang-on-apple.patch",
  "0006-append-the-extra-flags-to-every-apple-compile.patch",
  "0007-pass-the-extra-cmake-flags-to-the-apple-toolchain.patch",
] as const;

describe("Qt WebEngine's patch set", () => {
  test("holds its patches in the order they apply, each in its own directory", () => {
    const { patches } = qtwebengine();
    expect(patches.map((patch) => basename(patch.file))).toEqual([...PATCHES]);
    for (const patch of patches) {
      expect(patch.file).toBe(`patches/qtwebengine/${basename(patch.file)}`);
    }
  });

  test("every patch matches its pinned sha256", async () => {
    const sums = await Promise.all(
      qtwebengine().patches.map(async (patch) => ({ actual: await sha256File(patch.file), patch })),
    );
    for (const { actual, patch } of sums) {
      expect(`${patch.file} ${actual}`).toBe(`${patch.file} ${patch.sha256}`);
    }
  });
});
