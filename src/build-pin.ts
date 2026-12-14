// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Asset, AssetKey, Component } from "./pins";

/**
 * What each field of a component is to its identity: part of what shapes the build, or only a
 * description of it in the SBOM (producer, licence, purl, CPE and download address: the checksum
 * pins the bytes, wherever they are downloaded from). The type makes every field of `Component`
 * appear here, so a field added later must be placed before the code compiles.
 */
const ROLES: Readonly<Record<keyof Component, "build" | "describes">> = {
  assets: "build",
  build: "build",
  cpe: "describes",
  directory: "build",
  enable: "build",
  layers: "build",
  license: "describes",
  name: "build",
  omitted: "build",
  options: "build",
  optionsBy: "build",
  patches: "build",
  platforms: "build",
  producer: "describes",
  purl: "describes",
  sha256: "build",
  url: "describes",
  version: "build",
};

/** The fields of a component that shape its build, as `buildPinOf` gives them. */
export type BuildPin = Readonly<Record<string, unknown>>;

/** Each asset's checksum, without its download address. */
const assetSums = (assets: Readonly<Partial<Record<AssetKey, Asset>>>): Record<string, string> => {
  const sums: Record<string, string> = {};
  for (const [key, asset] of Object.entries(assets)) {
    sums[key] = asset.sha256;
  }
  return sums;
};

/**
 * A component without the fields that only describe it. A field missing from `ROLES` at run time
 * is kept: hashing too much rebuilds needlessly, hashing too little reuses a stale layer.
 */
export const buildPinOf = (entry: Readonly<Component>): BuildPin => {
  const roles: Readonly<Record<string, string>> = ROLES;
  const found: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (roles[key] !== "describes") {
      found[key] = value;
    }
  }
  if (roles["assets"] !== "describes" && entry.assets) {
    found["assets"] = assetSums(entry.assets);
  }
  return found;
};
