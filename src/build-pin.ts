// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { AssetKey, Component } from "./pins";

/**
 * The fields of a component that shape its build. The others (producer, licence, purl, CPE and
 * download address) only describe it in the SBOM: the checksum pins the bytes, wherever they are
 * downloaded from.
 */
export interface BuildPin {
  readonly name: string;
  readonly version: string;
  readonly sha256?: string;
  readonly assets?: Readonly<Partial<Record<AssetKey, Readonly<{ sha256: string }>>>>;
  readonly build: Component["build"];
  readonly options: Component["options"];
  readonly optionsBy: Component["optionsBy"];
  readonly platforms?: Component["platforms"];
  readonly patches: Component["patches"];
  readonly omitted?: Component["omitted"];
}

/** The fields of a component that shape its build. */
export const buildPinOf = ({
  assets,
  build,
  name,
  omitted,
  options,
  optionsBy,
  patches,
  platforms,
  sha256,
  version,
}: Readonly<Component>): BuildPin => {
  const found: BuildPin = { build, name, options, optionsBy, patches, version };
  if (assets) {
    const sums: Record<string, { sha256: string }> = {};
    for (const [key, asset] of Object.entries(assets)) {
      sums[key] = { sha256: asset.sha256 };
    }
    Object.assign(found, { assets: sums });
  }
  if (typeof sha256 === "string") {
    Object.assign(found, { sha256 });
  }
  return Object.assign(found, omitted && { omitted }, platforms && { platforms });
};
