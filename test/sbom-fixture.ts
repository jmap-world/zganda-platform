// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { APT_KEY_PREFIX, ENVIRONMENT_KEYS, MISE_KEY_PREFIX, MSVC_KEYS } from "../src/identity";
import type { Component } from "../src/pins";
import type { LayerRecord } from "../src/build-layer";
import { sumOf } from "./pins-support";

const QT_VERSION = "6.12.1";
const LINUX = "linux-x64-release-x86-64-v2";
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
    layers: ["dictionaries"],
    license: "NOASSERTION",
    name: "dictionaries",
    version: "26.8.2.2",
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

/** The environment of a Linux layer: the container, apt's versions and a build tool. */
const linuxEnvironment = (variant: string): Record<string, string> => ({
  [`${APT_KEY_PREFIX}libc6-dev`]: "2.39-0ubuntu8.4",
  [`${APT_KEY_PREFIX}libva-dev`]: "2.20.0-2build1",
  [ENVIRONMENT_KEYS.linuxContainer]:
    "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391",
  [ENVIRONMENT_KEYS.sourceDateEpoch]: "1767225600",
  [ENVIRONMENT_KEYS.variant]: variant,
  [`${MISE_KEY_PREFIX}cmake`]: "4.5.1",
});

export const MSVC = { fullVersion: "195237029", sdk: "10.0.26100.0", toolset: "14.52.37029" };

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

/** The records of a Linux variant's layers: its toolchain, Qt twice, its media and data. */
export const LINUX_RECORDS: readonly LayerRecord[] = [
  record({
    components: [{ name: "llvm", options: [], patches: [], sha256: sumOf("3"), version: "23.1.5" }],
    environment: linuxEnvironment(LINUX),
    key: "linux-x64",
    layer: "toolchain",
  }),
  record({
    components: [qtbase(["-DFEATURE_gui=OFF"])],
    environment: linuxEnvironment(LINUX),
    key: "linux-x64",
    layer: "qt-tools-base",
  }),
  record({
    components: [qtbase(["-DFEATURE_xcb=OFF"])],
    environment: linuxEnvironment(LINUX),
    key: LINUX,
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
    environment: linuxEnvironment(LINUX),
    key: LINUX,
    layer: "media",
  }),
  record({
    components: [
      {
        name: "dictionaries",
        options: ["*/*.dic"],
        patches: [],
        sha256: sumOf("6"),
        version: "26.8.2.2",
      },
    ],
    environment: { [ENVIRONMENT_KEYS.sourceDateEpoch]: "1767225600" },
    flags: NO_FLAGS,
    key: "all",
    layer: "dictionaries",
    tools: {},
  }),
];

/** The record of a Windows variant's media layer, with the MSVC versions its runner provided. */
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
      [MSVC_KEYS.toolset]: MSVC.toolset,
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

export const META = metaOf(LINUX);
export const WINDOWS_META = metaOf(WINDOWS);
