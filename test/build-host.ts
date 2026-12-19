// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LINUX_HOST, type PlatformId, hostOf, hostPlatform } from "../src/platform";

/**
 * Whether this machine builds variants. A Linux runner runs the checks but builds no variant, so
 * the tests that build with the host's own compilers are skipped there.
 */
export const BUILDS_HERE = hostOf() !== LINUX_HOST.id;

/**
 * The platform the tests that build use: this machine's. On a Linux runner, where those tests are
 * skipped, it is macOS arm64, so that the modules that name it still load.
 */
export const buildPlatform = (): PlatformId => {
  if (BUILDS_HERE) {
    return hostPlatform();
  }
  return "macos-arm64";
};
