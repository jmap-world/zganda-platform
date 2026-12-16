// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { compilerOf, fullVersionOf } from "../probe";
import { RefusalError } from "../lib";

/**
 * Refuses a `cl` whose `_MSC_FULL_VER` is not the one `toolchain.json` records as
 * `msvc_full_version`. Release layers on Windows hold `/GL` objects, which link only with the
 * compiler build that made them, older or newer alike. `clBanner` is what `cl` printed with no
 * arguments.
 */
export const checkMsvc = (clBanner: string, platformFullVersion: string): void => {
  const found = fullVersionOf(compilerOf(clBanner));
  if (found !== platformFullVersion) {
    throw new RefusalError(
      `cl's _MSC_FULL_VER ${found} is not the platform's ${platformFullVersion}: install the Visual Studio Build Tools release that \`[msvc]\` of the platform's pins/environment.toml pins, and enter its environment`,
    );
  }
};
