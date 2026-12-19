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

/**
 * QtPdf's own static C runtime feature, which only Windows is given: it gives Chromium's objects
 * the static runtime. Qt's `static_runtime` is never given, since Qt would then build QtPdf's own
 * objects with the debug runtime in a debug variant.
 */
const STATIC_RUNTIME: Readonly<Record<string, readonly string[]>> = {
  windows: ["-DQT_FEATURE_pdf_static_runtime=ON"],
};
/**
 * The `webengine_system_*` features turned on, by OS. On macOS pdfium uses the prefix's libjpeg,
 * which Qt Gui links too, so that a program does not link a second libjpeg.
 */
const SYSTEM_FEATURES_ON: Readonly<Record<string, readonly string[]>> = { macos: ["libjpeg"] };

/** The options that turn pkg-config on, by OS: gn finds the prefix's libjpeg through it. */
const PKG_CONFIG: Readonly<Record<string, readonly string[]>> = {
  macos: ["-DQT_SKIP_BUILD_INTERNALS_PKG_CONFIG_FEATURE=ON", "-DFEATURE_pkg_config=ON"],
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

describe.each(cases)("%s: QtPdf", (_id, variant) => {
  const options = optionsFor(qtwebengine(), variant);
  /** The options that set one `webengine_system_*` feature. */
  const systemOptions = (feature: string): string[] => {
    const name = `-DFEATURE_webengine_system_${feature}`;
    return options.filter((option) => option.startsWith(`${name}=`));
  };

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

  test("pdfium uses Chromium's bundled libraries, but for the prefix's libjpeg on macOS", () => {
    const on: readonly string[] = SYSTEM_FEATURES_ON[osOf(variant)] ?? [];
    for (const feature of WEBENGINE_SYSTEM_FEATURES.filter((name) => !on.includes(name))) {
      expect(systemOptions(feature)).toEqual([`-DFEATURE_webengine_system_${feature}=OFF`]);
    }
    for (const feature of on) {
      expect(systemOptions(feature)).toEqual([`-DFEATURE_webengine_system_${feature}=ON`]);
    }
  });

  test("macOS alone turns pkg-config on, through which gn finds the prefix's libjpeg", () => {
    const given = options.filter((option) => /pkg_config/iu.test(option));
    expect(given).toEqual([...(PKG_CONFIG[osOf(variant)] ?? [])]);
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

  test("the jumbo build stays on, as Qt WebEngine has it by default", () => {
    expect(options.filter((option) => option.includes("webengine_jumbo_build"))).toEqual([]);
  });
});

describe("QtPdf's build", () => {
  test("installs neither Node.js nor html5lib: QtPdf needs neither", () => {
    const names = ENVIRONMENT.tools.map((entry) => entry.name);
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
  "0005-accept-llvm-clang-on-apple.patch",
  "0006-append-the-extra-flags-to-every-apple-compile.patch",
  "0007-pass-the-extra-cmake-flags-to-the-apple-toolchain.patch",
  "0008-build-qtpdf-with-the-system-libjpeg.patch",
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
