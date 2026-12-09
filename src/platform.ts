// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "./lib";
import process from "node:process";

export type PlatformId =
  | "macos-arm64"
  | "linux-x64"
  | "linux-arm64"
  | "windows-x64"
  | "windows-arm64";
export type Os = "macos" | "linux" | "windows";
export type Kind = "release" | "debug" | "asan";
export type Level = "x86-64-v2" | "x86-64-v3" | "armv8-a" | "armv8.2-a" | "apple-m1";

export interface Platform {
  readonly id: PlatformId;
  readonly os: Os;
  readonly arch: "x64" | "arm64";
  /** The GitHub-hosted runner label the platform is built on, natively. */
  readonly runner: string;
  /** The CPU level that debug and ASan variants are built for. */
  readonly baseline: Level;
}

export interface Variant {
  readonly id: string;
  readonly platform: PlatformId;
  readonly kind: Kind;
  readonly level: Level;
}

export const PLATFORMS: Readonly<Record<PlatformId, Platform>> = {
  "linux-arm64": {
    arch: "arm64",
    baseline: "armv8-a",
    id: "linux-arm64",
    os: "linux",
    runner: "ubuntu-26.04-arm",
  },
  "linux-x64": {
    arch: "x64",
    baseline: "x86-64-v2",
    id: "linux-x64",
    os: "linux",
    runner: "ubuntu-26.04",
  },
  "macos-arm64": {
    arch: "arm64",
    baseline: "apple-m1",
    id: "macos-arm64",
    os: "macos",
    runner: "macos-26",
  },
  "windows-arm64": {
    arch: "arm64",
    baseline: "armv8.2-a",
    id: "windows-arm64",
    os: "windows",
    runner: "windows-11-arm",
  },
  "windows-x64": {
    arch: "x64",
    baseline: "x86-64-v2",
    id: "windows-x64",
    os: "windows",
    runner: "windows-2025",
  },
};

const release = (platform: PlatformId, level: Level): Variant => ({
  id: `${platform}-release-${level}`,
  kind: "release",
  level,
  platform,
});

/** A debug or ASan variant, built at the platform's baseline level. */
const atBaseline = (platform: PlatformId, kind: "debug" | "asan"): Variant => ({
  id: `${platform}-${kind}`,
  kind,
  level: PLATFORMS[platform].baseline,
  platform,
});

export const VARIANTS: readonly Variant[] = [
  release("macos-arm64", "apple-m1"),
  atBaseline("macos-arm64", "debug"),
  release("linux-x64", "x86-64-v2"),
  release("linux-x64", "x86-64-v3"),
  atBaseline("linux-x64", "debug"),
  atBaseline("linux-x64", "asan"),
  release("linux-arm64", "armv8-a"),
  release("linux-arm64", "armv8.2-a"),
  atBaseline("linux-arm64", "debug"),
  atBaseline("linux-arm64", "asan"),
  release("windows-x64", "x86-64-v2"),
  release("windows-x64", "x86-64-v3"),
  atBaseline("windows-x64", "debug"),
  release("windows-arm64", "armv8.2-a"),
  atBaseline("windows-arm64", "debug"),
];

/** The variant with this id, or a refusal that lists the valid ids. */
export const variantById = (id: string): Variant => {
  const found = VARIANTS.find((variant) => variant.id === id);
  if (found) {
    return found;
  }
  const valid = VARIANTS.map((variant) => variant.id).join(", ");
  throw new RefusalError(`unknown variant \`${id}\`: use one of ${valid}`);
};

/** The variants built on one platform, in the order of `VARIANTS`. */
export const variantsOf = (platform: PlatformId): Variant[] =>
  VARIANTS.filter((variant) => variant.platform === platform);

const HOST_PLATFORMS: Readonly<Record<string, PlatformId>> = {
  "darwin-arm64": "macos-arm64",
  "linux-arm64": "linux-arm64",
  "linux-x64": "linux-x64",
  "win32-arm64": "windows-arm64",
  "win32-x64": "windows-x64",
};

/** The platform this process runs on, or a refusal: every platform builds natively. */
export const hostPlatform = (
  host: Readonly<{ platform: string; arch: string }> = process,
): PlatformId => {
  const { [`${host.platform}-${host.arch}`]: found } = HOST_PLATFORMS;
  if (!found) {
    throw new RefusalError(
      `this machine (${host.platform}, ${host.arch}) is none of the platforms: ${Object.values(HOST_PLATFORMS).join(", ")}`,
    );
  }
  return found;
};
