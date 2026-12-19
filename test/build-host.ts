// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { LINUX_HOST, type PlatformId, hostOf, hostPlatform } from "../src/platform";
import { test } from "bun:test";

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

/** A test that builds with the host's compilers, which a Linux runner does not run. */
export const buildTest = test.skipIf(!BUILDS_HERE);
