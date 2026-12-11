// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, optionsFor, readEnvironment, readPins } from "../src/pins";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { ICU_KEPT } from "../src/layers/icu";
import { MEDIA_KEPT } from "../src/layers/media";

const PINS = await readPins("pins", { forBuild: true });
const ENVIRONMENT = await readEnvironment("pins");
const MEDIA = PINS.filter((entry) => entry.layer === "media");
const NOT_FOUND = -1;
const FIRST = 0;

const named = (name: string): Component => {
  const found = PINS.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no component ${name}`);
  }
  return found;
};

const variantOf = (match: (variant: Variant) => boolean): Variant => {
  const found = VARIANTS.find((variant) => match(variant));
  if (!found) {
    throw new Error("no such variant");
  }
  return found;
};

/**
 * For each ICU and media component, the options that turn off its programs, examples, tests and
 * documentation, as far as the project has such options. A component added to either layer must
 * be added here, with what its project offers.
 */
const SWITCHED_OFF: Readonly<Record<string, readonly string[]>> = {
  dav1d: ["-Denable_tools=false", "-Denable_examples=false", "-Denable_tests=false"],
  ffmpeg: ["--disable-programs", "--disable-doc"],
  highway: ["-DHWY_ENABLE_TESTS=OFF", "-DHWY_ENABLE_EXAMPLES=OFF", "-DBUILD_TESTING=OFF"],
  icu: ["--disable-tests", "--disable-samples", "--disable-extras"],
  imath: ["-DBUILD_TESTING=OFF", "-DPYTHON=OFF"],
  lcms2: ["-Dutils=false", "-Dtests=disabled"],
  libavif: ["-DAVIF_BUILD_APPS=OFF", "-DAVIF_BUILD_TESTS=OFF", "-DAVIF_BUILD_EXAMPLES=OFF"],
  libde265: ["-DENABLE_DECODER=OFF", "-DENABLE_ENCODER=OFF", "-DENABLE_SDL=OFF"],
  libdeflate: ["-DLIBDEFLATE_BUILD_GZIP=OFF", "-DLIBDEFLATE_BUILD_TESTS=OFF"],
  libheif: ["-DWITH_EXAMPLES=OFF", "-DWITH_FUZZERS=OFF", "-DBUILD_TESTING=OFF"],
  libjxl: [
    "-DJPEGXL_ENABLE_TOOLS=OFF",
    "-DJPEGXL_ENABLE_DEVTOOLS=OFF",
    "-DJPEGXL_ENABLE_EXAMPLES=OFF",
    "-DJPEGXL_ENABLE_BENCHMARK=OFF",
    "-DBUILD_TESTING=OFF",
  ],
  libraw: ["--disable-examples"],
  libtiff: ["-Dtiff-tools=OFF", "-Dtiff-tests=OFF", "-Dtiff-contrib=OFF", "-Dtiff-docs=OFF"],
  libwebp: [
    "-DWEBP_BUILD_ANIM_UTILS=OFF",
    "-DWEBP_BUILD_CWEBP=OFF",
    "-DWEBP_BUILD_DWEBP=OFF",
    "-DWEBP_BUILD_EXTRAS=OFF",
  ],
  openexr: [
    "-DOPENEXR_BUILD_TOOLS=OFF",
    "-DOPENEXR_INSTALL_TOOLS=OFF",
    "-DOPENEXR_BUILD_EXAMPLES=OFF",
    "-DBUILD_TESTING=OFF",
  ],
  openjpeg: ["-DBUILD_CODEC=OFF", "-DBUILD_TESTING=OFF", "-DBUILD_DOC=OFF"],
  openjph: ["-DOJPH_BUILD_EXECUTABLES=OFF", "-DOJPH_BUILD_TESTS=OFF"],
};

/** The media libraries each one is built against, which must come before it in the file. */
const USES: Readonly<Record<string, readonly string[]>> = {
  ffmpeg: ["dav1d"],
  libavif: ["dav1d"],
  libheif: ["libde265", "dav1d"],
  libjxl: ["highway", "lcms2"],
  libraw: ["lcms2"],
  libtiff: ["libwebp"],
  openexr: ["imath", "libdeflate", "openjph"],
};

/** The options of `wanted` that the component lacks. */
const lacking = (name: string, wanted: readonly string[]): string[] => {
  const { options } = named(name);
  return wanted.filter((option) => !options.includes(option));
};

test("every ICU and media component has its switched-off options listed, and none is unknown", () => {
  const names = PINS.filter((entry) => entry.layer === "icu" || entry.layer === "media").map(
    (entry) => entry.name,
  );
  expect(names.toSorted()).toEqual(Object.keys(SWITCHED_OFF).toSorted());
});

describe.each(Object.entries(SWITCHED_OFF))("%s", (name, wanted) => {
  test("turns off its programs, examples, tests and documentation", () => {
    expect(lacking(name, wanted)).toEqual([]);
  });
});

test("each media component comes after the media libraries it is built against", () => {
  const order = MEDIA.map((entry) => entry.name);
  for (const [name, uses] of Object.entries(USES)) {
    for (const used of uses) {
      expect(order.indexOf(used)).not.toBe(NOT_FOUND);
      expect(order.indexOf(used)).toBeLessThan(order.indexOf(name));
    }
  }
});

test("ICU builds its full data into a static library, and keeps none of its tools", () => {
  expect(named("icu").options).toContain("--with-data-packaging=static");
  const { icu: kept = [] } = ICU_KEPT;
  expect(kept.filter((path) => path.startsWith("bin/") || path.startsWith("sbin/"))).toEqual([]);
  expect(kept).toContain("lib/libicudata.");
});

test("FFmpeg's options begin by turning everything off, and say what the SBOM leaves out", () => {
  const ffmpeg = named("ffmpeg");
  expect(ffmpeg.build).toBe("configure");
  const first = [
    "--disable-everything",
    "--disable-autodetect",
    "--disable-network",
    "--disable-programs",
    "--disable-doc",
    "--disable-encoders",
    "--disable-muxers",
  ];
  expect(ffmpeg.options.slice(FIRST, first.length)).toEqual(first);
  expect(ffmpeg.omitted).toEqual(["encoders", "muxers", "network protocols", "GPL components"]);
  expect(ffmpeg.options).toContain("--enable-libdav1d");
  expect(ffmpeg.options).not.toContain("--enable-gpl");
  expect(ffmpeg.options).not.toContain("--enable-nonfree");
});

test("FFmpeg enables each platform's hardware decoders, and nothing of another's", () => {
  const ffmpeg = named("ffmpeg");
  const of = (os: string): string[] =>
    optionsFor(
      ffmpeg,
      variantOf((variant) => PLATFORMS[variant.platform].os === os),
    );
  expect(of("macos")).toContain("--enable-videotoolbox");
  const missing = (os: string, wanted: readonly string[]): string[] =>
    wanted.filter((option) => !of(os).includes(option));
  expect(missing("linux", ["--enable-vaapi", "--enable-libdrm"])).toEqual([]);
  expect(
    missing("windows", [
      "--toolchain=msvc",
      "--enable-d3d11va",
      "--enable-dxva2",
      "--extra-cflags=-DLZMA_API_STATIC",
    ]),
  ).toEqual([]);
  expect(of("linux")).not.toContain("--enable-videotoolbox");
  expect(of("macos")).not.toContain("--enable-vaapi");
});

test("FFmpeg's Linux jobs have the development files of libva and libdrm", () => {
  for (const name of ["libva-dev", "libdrm-dev"]) {
    const withJob = ENVIRONMENT.apt.filter(
      (entry) => entry.name === name && entry.jobs.includes("media"),
    );
    expect(withJob).not.toEqual([]);
  }
});

test("the media layer keeps FFmpeg's five libraries and their pkg-config files", () => {
  const { ffmpeg: kept = [] } = MEDIA_KEPT;
  for (const name of ["avcodec", "avformat", "avutil", "swresample", "swscale"]) {
    expect(kept).toContain(`lib/pkgconfig/lib${name}.pc`);
    expect(kept).toContain(`include/lib${name}/`);
  }
});

test("LibRaw decodes lossy DNG with libjpeg on Windows too, whose library its test cannot link", () => {
  const options = optionsFor(
    named("libraw"),
    variantOf((variant) => PLATFORMS[variant.platform].os === "windows"),
  );
  expect(options).toContain("ac_cv_lib_jpeg_jpeg_mem_src=yes");
  expect(named("libraw").options).not.toContain("ac_cv_lib_jpeg_jpeg_mem_src=yes");
});

test("OpenEXR builds on the pinned libdeflate and OpenJPH, and never fetches its own", () => {
  expect(
    lacking("openexr", [
      "-DOPENEXR_FORCE_INTERNAL_DEFLATE=OFF",
      "-DOPENEXR_FORCE_INTERNAL_OPENJPH=OFF",
      "-DOPENEXR_FORCE_INTERNAL_IMATH=OFF",
      "-DFETCHCONTENT_FULLY_DISCONNECTED=ON",
    ]),
  ).toEqual([]);
});
