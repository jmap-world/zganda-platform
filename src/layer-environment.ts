// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Environment, LayerName, Tool } from "./pins";
import { MSVC_KEYS, type Probed, fullVersionOf } from "./probe";
import type { PlatformId, Variant } from "./platform";
import { RefusalError } from "./lib";
import type { Repository } from "./build-code";

/**
 * The names of the keys of an identity's environment, which layer records and SBOMs repeat.
 * `MSVC_KEYS` names the Windows keys.
 */
export const ENVIRONMENT_KEYS = {
  sourceDateEpoch: "source_date_epoch",
  variant: "variant",
  xcode: "xcode",
} as const;

/** The prefix of a build tool's key: `mise:<name>` → the version mise.toml pins. */
export const MISE_KEY_PREFIX = "mise:";

/** The prefix of a run-time package's key: `npm:<lock key>` → `<version> <integrity>`. */
export const PACKAGE_KEY_PREFIX = "npm:";

/**
 * The prefix of a `[[tool]]`'s keys: `tool:<name>` → its version, and
 * `tool:<name>` + `TOOL_SHA256_SUFFIX` → its checksums.
 */
export const TOOL_KEY_PREFIX = "tool:";
export const TOOL_SHA256_SUFFIX = ":sha256";

/** A tool's checksums: its one `sha256`, or `<asset>=<sha256>` for each of its assets. */
const toolSums = ({ assets = {}, sha256 = "" }: Readonly<Tool>): string => {
  const sums = [sha256];
  for (const [key, asset] of Object.entries(assets)) {
    sums.push(`${key}=${asset.sha256}`);
  }
  return sums
    .filter((sum) => sum !== "")
    .toSorted()
    .join(" ");
};

/** Each key of a record with a prefix put before it. */
const prefixed = (
  prefix: string,
  record: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]: readonly [string, string]) => [
      `${prefix}${key}`,
      value,
    ]),
  );

/**
 * What every layer's environment holds: the epoch, the build tools of mise.toml, the packages
 * the build code loads, and each `[[tool]]` the layer's jobs install. A tool limited to some
 * platforms counts for a layer of a platform only when that platform is one of them.
 */
const commonEnvironment = (
  layer: LayerName,
  sources: EnvironmentSources,
  platform?: PlatformId,
): Record<string, string> => {
  const { env, repository } = sources;
  const found = Object.assign(
    prefixed(MISE_KEY_PREFIX, repository.tools),
    prefixed(PACKAGE_KEY_PREFIX, repository.packages),
    { [ENVIRONMENT_KEYS.sourceDateEpoch]: String(env.sourceDateEpoch) },
  );
  const installed = env.tools.filter(
    (tool) =>
      tool.jobs.includes(layer) &&
      (!platform || !tool.platforms || tool.platforms.includes(platform)),
  );
  for (const tool of installed) {
    found[`${TOOL_KEY_PREFIX}${tool.name}`] = tool.version;
    found[`${TOOL_KEY_PREFIX}${tool.name}${TOOL_SHA256_SUFFIX}`] = toolSums(tool);
  }
  return found;
};

/** What a layer's environment is read from. */
export interface EnvironmentSources {
  readonly env: Environment;
  readonly probed: Probed;
  readonly repository: Repository;
}

/**
 * What a layer's builds run in on its platform. On Windows the compiler is the pinned one, the
 * same for every job of a run, and the SDK the one the probe of the platform's runner read.
 */
const platformEnvironment = (
  platform: PlatformId,
  sources: EnvironmentSources,
): Record<string, string> => {
  if (platform === "macos-arm64") {
    return { [ENVIRONMENT_KEYS.xcode]: sources.env.xcode };
  }
  const { [platform]: probe } = sources.probed.msvc;
  if (!probe) {
    throw new RefusalError(`no MSVC probe for ${platform}: run the probe job on ${platform} first`);
  }
  return {
    [MSVC_KEYS.fullVersion]: fullVersionOf(sources.env.msvc.compiler),
    [MSVC_KEYS.sdk]: probe.windowsSdkVersion,
  };
};

/**
 * The environment of a layer's build: what every layer's holds, and for a layer built as a
 * variant, what its platform's builds run in and the variant itself.
 */
export const environmentOf = (
  layer: LayerName,
  sources: EnvironmentSources,
  built?: Variant,
): Record<string, string> => {
  if (!built) {
    return commonEnvironment(layer, sources);
  }
  return Object.assign(
    commonEnvironment(layer, sources, built.platform),
    platformEnvironment(built.platform, sources),
    { [ENVIRONMENT_KEYS.variant]: built.id },
  );
};
