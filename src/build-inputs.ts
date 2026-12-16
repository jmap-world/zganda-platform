// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  APT_KEY_PREFIX,
  type AptProbe,
  DPKG_QUERY_FORMAT,
  MSVC_KEYS,
  type Probed,
  belowKeys,
  readAptProbe,
  readProbe,
} from "./identity";
import type { Environment, LayerName } from "./pins";
import { RefusalError, run } from "./lib";
import { file, spawn } from "bun";
import type { LayerSpec } from "./layers";
import type { Variant } from "./platform";
import { isTable } from "./toml-table";
import { join } from "node:path/posix";
import process from "node:process";

const SHA256 = /^[0-9a-f]{64}$/u;
const NONE = 0;

/**
 * What a program prints when run with no arguments, both streams together. MSVC's `cl` prints its
 * banner to the error stream, then its usage, and has no option that prints its version alone.
 */
export const bannerOf = async (program: string): Promise<string> => {
  const read = async (): Promise<string> => {
    const child = spawn({ cmd: [program], stderr: "pipe", stdout: "pipe" });
    const [stderr, stdout] = await Promise.all([
      child.stderr.text(),
      child.stdout.text(),
      child.exited,
    ]);
    return `${stderr}${stdout}`;
  };
  const banner = await read().catch((error: unknown) => {
    throw new RefusalError(
      `could not start \`${program}\`: enter the MSVC environment with vcvarsall.bat <x64|arm64> first`,
      { cause: error },
    );
  });
  return banner;
};

/** The installed versions of the dependency closure of the layer's own apt packages. */
const aptProbe = async (layer: LayerName, env: Environment): Promise<AptProbe> => {
  const installed = await run(["dpkg-query", "-W", "-f", DPKG_QUERY_FORMAT]);
  const own = env.apt.filter((entry) => entry.jobs.includes(layer));
  return readAptProbe(installed, own);
};

/**
 * What this runner provides that a layer's identity holds: on Linux, the versions of the dependency
 * closure of the layer's own apt packages, since a layer job installs only those; on Windows, the
 * Windows SDK that vcvarsall set up, after `cl` is checked to be the pinned compiler. macOS, and
 * a layer of every platform, have nothing to read.
 */
export const probeHost = async (
  layer: LayerName,
  env: Environment,
  built?: Variant,
): Promise<Probed> => {
  if (!built) {
    return { apt: {}, msvc: {} };
  }
  const { platform } = built;
  if (platform === "linux-x64" || platform === "linux-arm64") {
    const apt = await aptProbe(layer, env);
    return { apt: { [platform]: apt }, msvc: {} };
  }
  if (platform === "windows-x64" || platform === "windows-arm64") {
    const banner = await bannerOf("cl");
    return { apt: {}, msvc: { [platform]: readProbe(process.env, banner, env.msvc.compiler) } };
  }
  return { apt: {}, msvc: {} };
};

/** The file a layer's record is written to, in the output directory and under `--deps`. */
export const recordName = (layer: LayerName, key: string): string => `${layer}-${key}.record.json`;

/** The file a layer's archive is packed into, in the output directory and under `--deps`. */
export const archiveName = (layer: LayerName, key: string): string => `${layer}-${key}.tar.gz`;

/** The identity in the record of one layer below, `<layer>@<key>`, checked to be that layer's. */
const identityIn = async (layer: LayerSpec, deps: string, below: string): Promise<string> => {
  const [name = "", key = ""] = below.split("@");
  const lower = layer.below.find((candidate) => candidate === name);
  if (!lower) {
    throw new TypeError(`${below} is not below layer \`${layer.name}\``);
  }
  const path = join(deps, recordName(lower, key));
  const text = await file(path)
    .text()
    .catch((error: unknown) => {
      throw new RefusalError(`${path} is missing: put the record of ${below} beside its files`, {
        cause: error,
      });
    });
  const record: unknown = JSON.parse(text);
  if (
    !isTable(record) ||
    record["layer"] !== name ||
    record["key"] !== key ||
    typeof record["identity"] !== "string" ||
    !SHA256.test(record["identity"])
  ) {
    throw new RefusalError(
      `${path} is not the record of ${below}: it needs its layer, key and identity`,
    );
  }
  return record["identity"];
};

/** `<layer>@<key>` → identity, of each layer directly beneath, from their records in `deps`. */
export const identitiesBelow = async (
  layer: LayerSpec,
  deps: string,
  variant?: Variant,
): Promise<Record<string, string>> => {
  const keys = belowKeys(layer, variant);
  const identities = await Promise.all(
    keys.map(async (below) => {
      const identity = await identityIn(layer, deps, below);
      return identity;
    }),
  );
  return Object.fromEntries(keys.map((below, index) => [below, identities[index] ?? ""]));
};

/**
 * Whether an environment key holds what a probe read on a runner, and so can differ between the
 * plan's runner and this one: an apt package's version, or the Windows SDK. The compiler is
 * pinned, so every job of a run has the plan's.
 */
const isProbedKey = (key: string): boolean =>
  key.startsWith(APT_KEY_PREFIX) || key === MSVC_KEYS.sdk;

/** Each apt or SDK entry whose value differs between the planned and this runner's environment. */
const probedDifferences = (
  planned: Readonly<Record<string, string>>,
  here: Readonly<Record<string, string>>,
): string[] => {
  const keys = [...new Set([...Object.keys(planned), ...Object.keys(here)])]
    .filter((key) => isProbedKey(key) && planned[key] !== here[key])
    .toSorted();
  return keys.map(
    (key) => `${key} was ${planned[key] ?? "absent"} for the plan, ${here[key] ?? "absent"} here`,
  );
};

/** What a refusal of a differing identity names, besides the two identities. */
const differencesOf = (
  planned: Readonly<Record<string, string>>,
  here: Readonly<Record<string, string>>,
): string => {
  const differences = probedDifferences(planned, here);
  if (differences.length === NONE) {
    return "no apt package or Windows SDK differs, so the layers below or the repository do";
  }
  return differences.join("; ");
};

/** An identity and the environment it was computed with. */
export interface Computed {
  readonly identity: string;
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * Refuses to build a layer whose identity differs from the one the plan computed, naming both
 * and every apt package or Windows SDK that differs between the two environments: this runner's
 * SDK or packages are then not the ones the plan saw.
 */
export const checkIdentity = (planned: Computed, here: Computed): void => {
  if (planned.identity === here.identity) {
    return;
  }
  throw new RefusalError(
    `the plan's identity is ${planned.identity}, but this runner's is ${here.identity}: ${differencesOf(planned.environment, here.environment)}`,
  );
};

/**
 * Refuses a plan's probe that holds no probe of the platform a layer is built on: the plan's
 * environment could not be computed to compare with this runner's.
 */
export const checkPlannedProbe = (planned: Probed, built?: Variant): void => {
  if (!built) {
    return;
  }
  const { platform } = built;
  const missing =
    ((platform === "linux-x64" || platform === "linux-arm64") && !planned.apt[platform]) ||
    ((platform === "windows-x64" || platform === "windows-arm64") && !planned.msvc[platform]);
  if (missing) {
    throw new RefusalError(
      `the plan's probe has no probe of ${platform}: pass the probe the plan computed the identities from, with every platform's probe in it`,
    );
  }
};
