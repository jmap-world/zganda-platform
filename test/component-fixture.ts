// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Component } from "../src/pins";
import { sumOf } from "./pins-support";

export const ALPHA: Component = {
  build: "cmake",
  layers: ["base"],
  license: "MIT",
  name: "alpha",
  options: ["-DCOMMON=ON"],
  optionsBy: { linux: ["-DOS=linux"] },
  patches: [{ file: "patches/alpha/fix.patch", sha256: sumOf("2") }],
  producer: "The Alpha Project",
  purl: "pkg:generic/alpha@1.2.3",
  sha256: sumOf("1"),
  url: "https://example.org/alpha-{version}.tar.xz",
  version: "1.2.3",
};

/** The modules that compute identities, and so are not one of their inputs. */
export const EXCLUDED_MODULES = [
  "src/identity.ts",
  "src/build-code.ts",
  "src/build-pin.ts",
  "src/layer-environment.ts",
  "src/probe.ts",
  "src/apt-probe.ts",
  "src/runtime-packages.ts",
];

/** A component of the base layer downloaded per platform, as LLVM's release is. */
export const DELTA: Component = {
  assets: {
    "linux-arm64": { sha256: sumOf("d"), url: "https://example.org/delta-{version}-a.tar.xz" },
    "linux-x64": { sha256: sumOf("e"), url: "https://example.org/delta-{version}-x.tar.xz" },
  },
  build: "cmake",
  layers: ["base"],
  license: "BSD-3-Clause",
  name: "delta",
  omitted: ["the examples"],
  options: [],
  optionsBy: {},
  patches: [],
  platforms: ["linux-x64", "linux-arm64"],
  producer: "The Delta Project",
  purl: "pkg:generic/delta@4.0",
  version: "4.0",
};

export const QT: Component = {
  build: "qt",
  layers: ["qt-base"],
  license: "LGPL-3.0-only",
  name: "qtbase",
  options: ["-DFEATURE_xcb=OFF"],
  optionsBy: {},
  patches: [],
  producer: "The Qt Company",
  purl: "pkg:generic/qtbase@6.11.1",
  sha256: sumOf("3"),
  url: "https://example.org/qtbase-{version}.tar.xz",
  version: "6.11.1",
};
