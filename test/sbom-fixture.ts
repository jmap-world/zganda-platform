// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { ENVIRONMENT_KEYS, MISE_KEY_PREFIX, MSVC_KEYS } from "../src/identity";
import type { Component } from "../src/pins";
import type { LayerRecord } from "../src/build-layer";
import { sumOf } from "./pins-support";

const QT_VERSION = "6.12.1";
const MACOS = "macos-arm64-release-apple-m1";
const WINDOWS = "windows-x64-release-x86-64-v2";

type PinFields = Readonly<
  Pick<Component, "name" | "layers" | "version" | "build"> & Partial<Component>
>;

/** What every pin of the fixture has unless it says otherwise. */
const pinDefaults = (fields: PinFields): Component => ({
  build: fields.build,
  layers: fields.layers,
  license: "MIT",
  name: fields.name,
  options: [],
  optionsBy: {},
  patches: [],
  producer: `The ${fields.name} developers`,
  purl: `pkg:generic/${fields.name}@${fields.version}`,
  sha256: sumOf("1"),
  url: "https://example.org/source.tar.xz",
  version: fields.version,
});

/** A pin of the fixture, with what every pin needs and nothing it may leave out. */
const pin = (fields: PinFields): Component => Object.assign(pinDefaults(fields), fields);

/** The features the fixture's FFmpeg leaves out. */
export const FFMPEG_OMITTED = ["encoders", "network protocols"];

export const PINS: readonly Component[] = [
  pin({
    build: "llvm-release",
    layers: ["toolchain"],
    license: "Apache-2.0 WITH LLVM-exception",
    name: "llvm",
    version: "23.1.5",
  }),
  pin({
    build: "qt",
    cpe: `cpe:2.3:a:qt:qt:${QT_VERSION}:*:*:*:*:*:*:*`,
    layers: ["qt-tools-base", "qt-base"],
    license: "LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only",
    name: "qtbase",
    version: QT_VERSION,
  }),
  pin({
    build: "configure",
    layers: ["media"],
    license: "LGPL-2.1-or-later",
    name: "ffmpeg",
    omitted: FFMPEG_OMITTED,
    version: "9.0.3",
  }),
  pin({
    build: "data",
    layers: ["fonts"],
    license: "NOASSERTION",
    name: "noto",
    version: "2026.12.01",
  }),
];

const FLAGS = {
  cflags: ["-O2"],
  cxxflags: ["-O2"],
  env: { CC: "clang" },
  ldflags: ["-fuse-ld=lld"],
  rustflags: [],
};
const NO_FLAGS = { cflags: [], cxxflags: [], env: {}, ldflags: [], rustflags: [] };

/** The pinned Xcode a macOS layer was built with. */
export const XCODE = "26.6";

/** The environment of a macOS layer: the pinned Xcode and a build tool. */
const macosEnvironment = (variant: string): Record<string, string> => ({
  [ENVIRONMENT_KEYS.sourceDateEpoch]: "1767225600",
  [ENVIRONMENT_KEYS.variant]: variant,
  [ENVIRONMENT_KEYS.xcode]: XCODE,
  [`${MISE_KEY_PREFIX}cmake`]: "4.5.1",
});

export const MSVC = { fullVersion: "195237032", sdk: "10.0.26100.0" };

type RecordFields = Readonly<
  Pick<LayerRecord, "layer" | "key" | "components"> & Partial<LayerRecord>
>;

/** The compilers a layer was built with, as each reports its version. */
export const COMPILERS = { cc: "clang version 23.1.5", cxx: "clang version 23.1.5" };

/** What every record of the fixture has unless it says otherwise. */
const recordDefaults = (fields: RecordFields): LayerRecord => ({
  archiveSha256: sumOf("a"),
  components: fields.components,
  environment: {},
  epoch: 0,
  flags: FLAGS,
  identity: sumOf("b"),
  key: fields.key,
  layer: fields.layer,
  planned: true,
  tools: COMPILERS,
});

const record = (fields: RecordFields): LayerRecord => Object.assign(recordDefaults(fields), fields);

const qtbase = (options: readonly string[]): LayerRecord["components"][number] => ({
  name: "qtbase",
  options,
  patches: [],
  sha256: sumOf("2"),
  version: QT_VERSION,
});

/** The records of a macOS variant's layers: its toolchain, Qt twice, its media and data. */
export const MACOS_RECORDS: readonly LayerRecord[] = [
  record({
    components: [{ name: "llvm", options: [], patches: [], sha256: sumOf("3"), version: "23.1.5" }],
    environment: macosEnvironment(MACOS),
    key: "macos-arm64",
    layer: "toolchain",
  }),
  record({
    components: [qtbase(["-DFEATURE_gui=OFF"])],
    environment: macosEnvironment(MACOS),
    key: "macos-arm64",
    layer: "qt-tools-base",
  }),
  record({
    components: [qtbase(["-DFEATURE_metal=ON"])],
    environment: macosEnvironment(MACOS),
    key: MACOS,
    layer: "qt-base",
  }),
  record({
    components: [
      {
        name: "ffmpeg",
        options: [
          "--disable-everything",
          "--enable-decoder=h264,vp9",
          "--enable-demuxer=mov",
          "--enable-parser=h264",
        ],
        patches: [{ file: "patches/ffmpeg/0001-flags.patch", sha256: sumOf("4") }],
        sha256: sumOf("5"),
        version: "9.0.3",
      },
    ],
    environment: macosEnvironment(MACOS),
    key: MACOS,
    layer: "media",
  }),
  record({
    components: [
      {
        name: "noto",
        options: ["fonts/*/*.ttf"],
        patches: [],
        sha256: sumOf("6"),
        version: "2026.12.01",
      },
    ],
    environment: { [ENVIRONMENT_KEYS.sourceDateEpoch]: "1767225600" },
    flags: NO_FLAGS,
    key: "all",
    layer: "fonts",
    tools: {},
  }),
];

/** The record of a Windows variant's media layer, with the pinned compiler and the runner's SDK. */
export const WINDOWS_RECORDS: readonly LayerRecord[] = [
  record({
    components: [
      {
        name: "ffmpeg",
        options: ["--enable-decoder=h264"],
        patches: [],
        sha256: sumOf("5"),
        version: "9.0.3",
      },
    ],
    environment: {
      [ENVIRONMENT_KEYS.variant]: WINDOWS,
      [MSVC_KEYS.fullVersion]: MSVC.fullVersion,
      [MSVC_KEYS.sdk]: MSVC.sdk,
    },
    key: WINDOWS,
    layer: "media",
  }),
];

const metaOf = (
  variant: string,
): Readonly<Record<"timestamp" | "variant" | "version", string>> => ({
  timestamp: "2026-12-16T12:00:00Z",
  variant,
  version: "0123abc",
});

export const META = metaOf(MACOS);
export const WINDOWS_META = metaOf(WINDOWS);
