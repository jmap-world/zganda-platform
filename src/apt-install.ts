// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Environment, LayerName } from "./pins";
import { RefusalError, eachInOrder, run } from "./lib";

/**
 * How a Linux job installs its `[[apt]]` packages in the pinned image. Every package the image
 * holds is first brought to the archive's version: otherwise a package would keep the image's
 * older version in a job that installs nothing that needs the newer one, and the job's closure
 * would differ from the one the probe saw, which installs every package.
 */

const NONE = 0;

/** The `[[apt]]` packages a job installs: those whose `jobs` include the layer, or all of them. */
export const aptPackagesOf = (env: Readonly<Environment>, layer?: LayerName): string[] =>
  env.apt
    .filter((entry) => typeof layer !== "string" || entry.jobs.includes(layer))
    .map((entry) => entry.name);

/** The commands that install the packages, in order; an empty list is refused. */
export const aptCommands = (packages: readonly string[]): string[][] => {
  if (packages.length === NONE) {
    throw new RefusalError(
      "no `[[apt]]` package names this layer: a job in the container installs at least git",
    );
  }
  return [
    ["apt-get", "update"],
    ["apt-get", "upgrade", "-y", "--no-install-recommends"],
    ["apt-get", "install", "-y", "--no-install-recommends", ...packages],
  ];
};

/** Installs the packages, without asking anything. */
export const aptInstall = async (packages: readonly string[]): Promise<void> => {
  await eachInOrder(aptCommands(packages), async (cmd: readonly string[]) => {
    await run(cmd, { env: { DEBIAN_FRONTEND: "noninteractive" }, showOutput: true });
  });
};
