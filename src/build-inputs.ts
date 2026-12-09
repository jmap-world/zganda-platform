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
const MSVC_NAMES: ReadonlySet<string> = new Set(Object.values(MSVC_KEYS));

/**
 * What a program prints when run with no arguments, both streams together. MSVC's `cl` prints its
 * banner to the error stream, then its usage, and has no option that prints its version alone.
 */
export const bannerOf = async (program: string): Promise<string> => {
  const child = spawn({ cmd: [program], stderr: "pipe", stdout: "pipe" });
  const [stderr, stdout] = await Promise.all([
    child.stderr.text(),
    child.stdout.text(),
    child.exited,
  ]);
  return `${stderr}${stdout}`;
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
 * MSVC toolset, SDK and compiler that vcvarsall set up. macOS, and a layer of every platform,
 * have nothing to read.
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
    return { apt: {}, msvc: { [platform]: readProbe(process.env, banner) } };
  }
  return { apt: {}, msvc: {} };
};

/** The file a layer's record is written to, in the output directory and under `--deps`. */
export const recordName = (layer: LayerName, key: string): string => `${layer}-${key}.record.json`;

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

const isProbedKey = (key: string): boolean => key.startsWith(APT_KEY_PREFIX) || MSVC_NAMES.has(key);

/** Each apt or MSVC entry whose value differs between the planned and this runner's environment. */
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
  planned: Readonly<Record<string, string>> | undefined,
  here: Readonly<Record<string, string>>,
): string => {
  if (!planned) {
    return "pass the plan's probe with `--probed` to see which apt or MSVC versions differ";
  }
  const differences = probedDifferences(planned, here);
  if (differences.length === NONE) {
    return "no apt or MSVC version differs, so the inputs below or the repository do";
  }
  return differences.join("; ");
};

/**
 * Refuses to build a layer whose identity differs from the one the plan computed, naming both
 * and, given the environment the plan computed it with, every apt or MSVC version that differs:
 * this runner's toolset or packages are then not the ones the plan saw.
 */
export const checkIdentity = (
  wanted: Readonly<{ identity?: string; environment?: Readonly<Record<string, string>> }>,
  computed: Readonly<{ identity: string; environment: Readonly<Record<string, string>> }>,
): void => {
  if (typeof wanted.identity !== "string" || wanted.identity === computed.identity) {
    return;
  }
  throw new RefusalError(
    `the plan's identity is ${wanted.identity}, but this runner's is ${computed.identity}: ${differencesOf(wanted.environment, computed.environment)}`,
  );
};
