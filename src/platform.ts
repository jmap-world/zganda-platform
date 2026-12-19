// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "./lib";
import process from "node:process";

export type PlatformId = "macos-arm64" | "windows-x64" | "windows-arm64";
export type Os = "macos" | "windows";
export type Kind = "release" | "debug";
export type Level = "x86-64-v2" | "x86-64-v3" | "armv8.2-a" | "apple-m1";

/**
 * A machine the scripts run on: a platform's own runner, or a Linux arm64 runner. Linux is no
 * platform: its runners run the checks and their tests, plan, publish, and build the layers of
 * every platform, which only copy files.
 */
export type HostId = PlatformId | "linux-arm64";
export type HostOs = Os | "linux";

/** The Linux host, and the GitHub-hosted runner label of every job that runs on Linux. */
export const LINUX_HOST = { id: "linux-arm64", runner: "ubuntu-26.04-arm" } as const;

export interface Platform {
  readonly id: PlatformId;
  readonly os: Os;
  readonly arch: "x64" | "arm64";
  /** The GitHub-hosted runner label the platform is built on, natively. */
  readonly runner: string;
  /** The CPU level that debug variants are built for. */
  readonly baseline: Level;
}

export interface Variant {
  readonly id: string;
  readonly platform: PlatformId;
  readonly kind: Kind;
  readonly level: Level;
}

export const PLATFORMS: Readonly<Record<PlatformId, Platform>> = {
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

/** A debug variant, built at the platform's baseline level. */
const atBaseline = (platform: PlatformId, kind: "debug"): Variant => ({
  id: `${platform}-${kind}`,
  kind,
  level: PLATFORMS[platform].baseline,
  platform,
});

export const VARIANTS: readonly Variant[] = [
  release("macos-arm64", "apple-m1"),
  atBaseline("macos-arm64", "debug"),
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

/** Every host: each platform, and the Linux runner. */
export const HOST_IDS: readonly HostId[] = [
  ...Object.values(PLATFORMS).map((platform) => platform.id),
  LINUX_HOST.id,
];

/** The host of each Node platform and architecture. */
const HOSTS: Readonly<Record<string, HostId>> = {
  "darwin-arm64": "macos-arm64",
  "linux-arm64": LINUX_HOST.id,
  "win32-arm64": "windows-arm64",
  "win32-x64": "windows-x64",
};

/** The machine this process runs on, or a refusal: every platform builds natively. */
export const hostOf = (host: Readonly<{ platform: string; arch: string }> = process): HostId => {
  const { [`${host.platform}-${host.arch}`]: found } = HOSTS;
  if (!found) {
    throw new RefusalError(
      `this machine (${host.platform}, ${host.arch}) is none of the hosts: ${Object.values(HOSTS).join(", ")}`,
    );
  }
  return found;
};

/** The operating system of a host. */
export const osOfHost = (host: HostId): HostOs => {
  if (host === LINUX_HOST.id) {
    return "linux";
  }
  return PLATFORMS[host].os;
};

/** The platform this process runs on, or a refusal on a Linux runner, which builds no variant. */
export const hostPlatform = (
  host: Readonly<{ platform: string; arch: string }> = process,
): PlatformId => {
  const found = hostOf(host);
  if (found === LINUX_HOST.id) {
    throw new RefusalError(
      `this machine (${host.platform}, ${host.arch}) is a Linux runner, which builds no variant: build a variant on its platform`,
    );
  }
  return found;
};
