// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { MSVC_KEYS, type MsvcProbe, readProbe } from "../probe";
import { PLATFORMS, type PlatformId } from "../platform";
import { bannerOf } from "../build-inputs";
import process from "node:process";

/**
 * MSVC and the Windows SDK, as the toolchain layer records them on Windows. They are the runner
 * image's, not installed by the layer: the record says which versions the layers were built with,
 * and how a consumer enters the same environment. Objects compiled with `/GL` link only with the
 * compiler that made them, so a consumer compares its own `_MSC_FULL_VER` with
 * `msvc_full_version` before it links release layers.
 */

/** The variables vcvarsall sets that show it found the toolset and the SDK. */
export const VCVARS_REQUIRED = ["VCToolsVersion", "WindowsSDKVersion"] as const;

/** How a consumer enters the MSVC environment the layers were built in. */
export interface MsvcEnter {
  readonly command: string;
  /** The variables that must be set after it: vcvarsall reports success even when it set none. */
  readonly required: readonly string[];
}

/** What `toolchain.json` records of MSVC. */
export type MsvcRecord = Readonly<Record<(typeof MSVC_KEYS)[keyof typeof MSVC_KEYS], string>> & {
  readonly enter: MsvcEnter;
};

/** The record of the MSVC versions a Windows platform's job found. */
export const msvcRecord = (probe: MsvcProbe, platform: PlatformId): MsvcRecord => ({
  enter: {
    command: `vcvarsall.bat ${PLATFORMS[platform].arch}`,
    required: [...VCVARS_REQUIRED],
  },
  [MSVC_KEYS.fullVersion]: probe.msvcFullVersion,
  [MSVC_KEYS.sdk]: probe.windowsSdkVersion,
  [MSVC_KEYS.toolset]: probe.vcToolsVersion,
});

/** The MSVC versions of this job's environment, which vcvarsall set up. */
export const readMsvc = async (): Promise<MsvcProbe> => {
  const banner = await bannerOf("cl");
  return readProbe(process.env, banner);
};
