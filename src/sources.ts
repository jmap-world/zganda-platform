// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, type PlatformId } from "./platform";
import { type Table, oneOf, onlyKeys, refuse, tableAt, text } from "./toml-table";
import { RefusalError } from "./lib";

export interface Asset {
  readonly url: string;
  readonly sha256: string;
}

export type AssetKey = PlatformId | "source";

/** Where a source comes from: exactly one of `url` with `sha256`, or `assets`, is set. */
export interface Source {
  readonly url?: string;
  readonly sha256?: string;
  readonly assets?: Readonly<Partial<Record<AssetKey, Asset>>>;
}

/** An entry with a source, as `sourceOf` reads it. */
export interface Sourced extends Source {
  readonly name: string;
  readonly version: string;
}

const SHA256 = /^[0-9a-f]{64}$/u;
const PLACEHOLDER = /\{[^}]*\}/gu;
const PLACEHOLDERS: ReadonlySet<string> = new Set(["{version}", "{minor}"]);
const MAJOR_AND_MINOR = 2;
const START = 0;
const NONE = 0;
const assetKeyOf = oneOf<AssetKey>(
  [...Object.values(PLATFORMS).map((platform) => platform.id), "source"],
  "asset platform",
);

/**
 * A checksum: 64 lowercase hex characters. An empty one is a gap that `pin-sums` fills, accepted
 * only when the pins are not read for a build.
 */
export const checksum = (table: Table, where: string, forBuild: boolean): string => {
  const { sha256 } = table;
  if (sha256 === "" && forBuild) {
    return refuse(where, "`sha256` is empty; run `bun src/pin-sums.ts pins` to fill it");
  }
  if (typeof sha256 !== "string" || (sha256 !== "" && !SHA256.test(sha256))) {
    return refuse(where, "`sha256` must be 64 lowercase hex characters");
  }
  return sha256;
};

/**
 * A download address, purl or CPE. Its placeholders are `{version}` and `{minor}`; a versioned
 * entry's download address holds `{version}`, so that a new version moves it.
 */
export const address = (url: string, where: string, versioned: boolean): string => {
  for (const placeholder of url.match(PLACEHOLDER) ?? []) {
    if (!PLACEHOLDERS.has(placeholder)) {
      refuse(where, `unknown placeholder \`${placeholder}\` in \`${url}\``);
    }
  }
  if (versioned && !url.includes("{version}")) {
    refuse(where, `\`${url}\` must hold \`{version}\`, so that a new version moves it`);
  }
  return url;
};

const assetOf = (value: unknown, where: string, forBuild: boolean): Asset => {
  const table = tableAt({ asset: value }, "asset", where);
  onlyKeys(table, ["url", "sha256"], where);
  return {
    sha256: checksum(table, where, forBuild),
    url: address(text(table, "url", where), where, true),
  };
};

const assetsOf = (table: Table, where: string, forBuild: boolean): Source => {
  const assets: Partial<Record<AssetKey, Asset>> = {};
  const given = Object.entries(tableAt(table, "assets", where));
  if (given.length === NONE) {
    return refuse(where, "`assets` is empty; give one asset for each platform built");
  }
  for (const [key, value] of given) {
    assets[assetKeyOf(key, where)] = assetOf(value, `${where}, asset \`${key}\``, forBuild);
  }
  return { assets };
};

/** The source of a versioned entry: one `url` with its `sha256`, or one asset per platform. */
export const readSource = (table: Table, where: string, forBuild: boolean): Source => {
  const hasUrl = "url" in table || "sha256" in table;
  if (hasUrl === "assets" in table) {
    return refuse(where, "give either `url` with `sha256`, or `assets`, and not both");
  }
  if (!hasUrl) {
    return assetsOf(table, where, forBuild);
  }
  return {
    sha256: checksum(table, where, forBuild),
    url: address(text(table, "url", where), where, true),
  };
};

/**
 * An address, purl or CPE with its placeholders filled: `{version}` with the version, and
 * `{minor}` with its first two parts, which Qt's and KDE's download directories name.
 */
export const expandUrl = (url: string, version: string): string => {
  const minor = version.split(".").slice(START, MAJOR_AND_MINOR).join(".");
  return url.replaceAll("{version}", version).replaceAll("{minor}", minor);
};

/**
 * The file to download for one platform, or for the source (`"source"`), with its address
 * expanded. A single `url` serves every key.
 */
export const sourceOf = (entry: Sourced, key: AssetKey): Asset => {
  const { assets = {}, name, sha256 = "", url, version } = entry;
  if (typeof url === "string") {
    return { sha256, url: expandUrl(url, version) };
  }
  const found = assets[key];
  if (!found) {
    const known = Object.keys(assets).join(", ");
    throw new RefusalError(`\`${name}\` has no asset for \`${key}\`; it has ${known}`);
  }
  return { sha256: found.sha256, url: expandUrl(found.url, version) };
};
