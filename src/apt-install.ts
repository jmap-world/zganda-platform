// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type AptJob, type Environment, readEnvironment } from "./pins";
import { DPKG_QUERY_FORMAT, readAptProbe } from "./probe";
import { RefusalError, eachInOrder, run } from "./lib";
import { layerNameOf } from "./layer-names";
import { runRetrying } from "./retry";

/**
 * How a Linux job installs its `[[apt]]` packages in the pinned image. Every package the image
 * holds is first brought to the snapshot's version: otherwise a package would keep the image's
 * older version in a job that installs nothing that needs the newer one, and the job's closure
 * would differ from the one the probe saw, which installs every package.
 */

const NONE = 0;
/** `apt-get <verb>`, the words that name a command in a refusal. */
const VERB_END = 2;

/** The `[[apt]]` packages a job installs: those whose `jobs` include it, or all of them. */
export const aptPackagesOf = (env: Readonly<Environment>, job?: AptJob): string[] =>
  env.apt
    .filter((entry) => typeof job !== "string" || entry.jobs.includes(job))
    .map((entry) => entry.name);

/**
 * Where the snapshot of the arm64 archive, ports.ubuntu.com, is. apt knows the snapshot hosts of
 * archive.ubuntu.com and security.ubuntu.com, but not of ports.ubuntu.com, and with no package
 * lists yet it installs from the live archive there without a word. The snapshot service serves
 * every architecture from the one archive, and nothing under `ubuntu-ports`.
 */
const PORTS_SNAPSHOT =
  "Acquire::Snapshots::URI::Host::ports.ubuntu.com=https://snapshot.ubuntu.com/ubuntu/@SNAPSHOTID@/";

/**
 * The commands that install the packages from a snapshot of the archive, in order; an empty list
 * is refused. Every command names the snapshot: apt keeps the lists of each snapshot apart, and
 * reads the live archive's in a command that names none. The update fails when any index fails
 * to download, where by default it warns and goes on with the lists it had.
 */
export const aptCommands = (packages: readonly string[], snapshot: string): string[][] => {
  if (packages.length === NONE) {
    throw new RefusalError(
      "no `[[apt]]` package names this layer: a job in the container installs at least git",
    );
  }
  const from = ["--snapshot", snapshot, "-o", PORTS_SNAPSHOT];
  return [
    ["apt-get", "update", "--error-on=any", ...from],
    ["apt-get", "upgrade", "-y", "--no-install-recommends", ...from],
    ["apt-get", "install", "-y", "--no-install-recommends", ...from, ...packages],
  ];
};

/** Installs the packages from the snapshot, without asking anything, trying each step again. */
export const aptInstall = async (packages: readonly string[], snapshot: string): Promise<void> => {
  await eachInOrder(aptCommands(packages, snapshot), async (cmd: readonly string[]) => {
    await runRetrying(cmd.slice(NONE, VERB_END).join(" "), cmd, {
      run: { env: { DEBIAN_FRONTEND: "noninteractive" }, showOutput: true },
    });
  });
};

/** The `[[apt]]` packages of the job named, a layer or another, or every one of them. */
const packagesOf = (env: Readonly<Environment>, job?: string): string[] => {
  if (typeof job !== "string") {
    return aptPackagesOf(env);
  }
  if (job === "smoke" || job === "verify-llvm") {
    return aptPackagesOf(env, job);
  }
  return aptPackagesOf(env, layerNameOf(job));
};

/**
 * Installs, from the snapshot, the `[[apt]]` packages whose `jobs` include the job named, or
 * every one of them, and says which.
 */
export const installFor = async (snapshot: string, job?: string): Promise<string> => {
  const env = await readEnvironment();
  const packages = packagesOf(env, job);
  await aptInstall(packages, snapshot);
  return `installed ${packages.join(" ")}`;
};

/**
 * Installs every `[[apt]]` package from the snapshot, then gives their closure and its installed
 * versions as one line of JSON: the versions a Linux layer's identity holds.
 */
export const probeApt = async (snapshot: string): Promise<string> => {
  await installFor(snapshot);
  const [env, installed] = await Promise.all([
    readEnvironment(),
    run(["dpkg-query", "-W", "-f", DPKG_QUERY_FORMAT]),
  ]);
  return JSON.stringify(readAptProbe(installed, env.apt));
};
