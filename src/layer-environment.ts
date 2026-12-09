// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { APT_KEY_PREFIX, MSVC_KEYS, type Probed } from "./probe";
import type { Environment, LayerName, Tool } from "./pins";
import type { PlatformId, Variant } from "./platform";
import { RefusalError } from "./lib";
import type { Repository } from "./build-code";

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

/**
 * What every layer's environment holds: the epoch, the build tools of mise.toml, and each
 * `[[tool]]` the layer's jobs install. A tool limited to some platforms counts for a layer of a
 * platform only when that platform is one of them.
 */
const commonEnvironment = (
  layer: LayerName,
  sources: EnvironmentSources,
  platform?: PlatformId,
): Record<string, string> => {
  const { env, repository } = sources;
  const found: Record<string, string> = { source_date_epoch: String(env.sourceDateEpoch) };
  for (const [name, version] of Object.entries(repository.tools)) {
    found[`mise:${name}`] = version;
  }
  const installed = env.tools.filter(
    (tool) =>
      tool.jobs.includes(layer) &&
      (!platform || !tool.platforms || tool.platforms.includes(platform)),
  );
  for (const tool of installed) {
    found[`tool:${tool.name}`] = tool.version;
    found[`tool:${tool.name}:sha256`] = toolSums(tool);
  }
  return found;
};

/** What a layer's environment is read from. */
export interface EnvironmentSources {
  readonly env: Environment;
  readonly probed: Probed;
  readonly repository: Repository;
}

/** The container, and the version the probe read of each apt package the layer installs. */
const linuxEnvironment = (
  layer: LayerName,
  platform: "linux-x64" | "linux-arm64",
  { env, probed }: EnvironmentSources,
): Record<string, string> => {
  const { [platform]: probe } = probed.apt;
  if (!probe) {
    throw new RefusalError(`no apt probe for ${platform}: run the probe job on ${platform} first`);
  }
  const found: Record<string, string> = { linux_container: env.linuxContainer };
  for (const { name } of env.apt.filter((entry) => entry.jobs.includes(layer))) {
    const { [name]: version } = probe.packages;
    if (typeof version !== "string") {
      throw new RefusalError(
        `the apt probe of ${platform} has no version of \`${name}\`: probe again with every [[apt]] package`,
      );
    }
    found[`${APT_KEY_PREFIX}${name}`] = version;
  }
  return found;
};

/** What a layer's builds run in on its platform. */
const platformEnvironment = (
  layer: LayerName,
  platform: PlatformId,
  sources: EnvironmentSources,
): Record<string, string> => {
  if (platform === "linux-x64" || platform === "linux-arm64") {
    return linuxEnvironment(layer, platform, sources);
  }
  if (platform === "macos-arm64") {
    return { xcode: sources.env.xcode };
  }
  const { [platform]: probe } = sources.probed.msvc;
  if (!probe) {
    throw new RefusalError(`no MSVC probe for ${platform}: run the probe job on ${platform} first`);
  }
  return {
    [MSVC_KEYS.fullVersion]: probe.msvcFullVersion,
    [MSVC_KEYS.sdk]: probe.windowsSdkVersion,
    [MSVC_KEYS.toolset]: probe.vcToolsVersion,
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
    platformEnvironment(layer, built.platform, sources),
    {
      variant: built.id,
    },
  );
};
