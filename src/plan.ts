// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BlockedPlatform, readBlocked } from "./blocked";
import { type LayerName, readEnvironment, readPins } from "./pins";
import { type LayerSpec, baselineOf, closureOf, layerKey, layerNamed } from "./layers";
import { PLATFORMS, VARIANTS, type Variant } from "./platform";
import { type Probed, parseProbed } from "./probe";
import { RefusalError, messageOf } from "./lib";
import { allIdentities } from "./identity";
import { file } from "bun";
import { parseArgs } from "node:util";
import process from "node:process";

/** One job of the build workflow: one layer, built for one key on one runner. */
export interface PlanEntry {
  readonly layer: LayerName;
  readonly key: string;
  /** The variant `build.ts` is given; absent for a layer of every platform. */
  readonly variant?: string;
  readonly runner: string;
  /** The image a Linux job runs in, by digest; absent on the other systems. */
  readonly container?: string;
  readonly identity: string;
  /** Every layer the build unpacks first, directly beneath or not, in build order. */
  readonly below: readonly {
    readonly layer: LayerName;
    readonly key: string;
    readonly identity: string;
  }[];
  /** False when a layer of this identity is published already, and is reused. */
  readonly build: boolean;
}

/** The runner of the layers built once for every platform, which run outside any container. */
const SHARED_RUNNER = PLATFORMS["linux-arm64"].runner;
const USAGE = "usage: bun src/plan.ts --probed <file holding the probes' JSON>";
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const INDENT = 2;

/** A `JSON.stringify` replacer that changes nothing, so that an indent can follow it. */
const asIs = (_key: string, value: unknown): unknown => value;
const NONE = 0;

/** The identity `allIdentities` computed for `<layer>@<key>`. */
const identityAt = (identities: Readonly<Map<string, string>>, key: string): string => {
  const found = identities.get(key);
  if (typeof found !== "string") {
    throw new TypeError(`${key} has no identity: pass every identity allIdentities returns`);
  }
  return found;
};

/** The variant each key of a layer is built as: its platforms' baselines, or every variant. */
const variantsOf = (layer: LayerSpec, blocked: Readonly<Set<string>>): Variant[] => {
  if (layer.scope === "platform") {
    return Object.values(PLATFORMS)
      .filter((platform) => !blocked.has(platform.id))
      .map((platform) => baselineOf(platform.id));
  }
  return VARIANTS.filter((variant) => !blocked.has(variant.platform));
};

/** Where the plan's jobs may run: the platforms that are blocked, and the Linux image. */
export interface Placement {
  readonly blocked: readonly BlockedPlatform[];
  /** The image every Linux job runs in, by digest. */
  readonly container: string;
}

interface Context {
  readonly identities: Readonly<Map<string, string>>;
  readonly published: Readonly<Set<string>>;
  readonly container: string;
}

/** The entry of one layer built for one variant, or once for every platform without one. */
const entryOf = (layer: LayerSpec, context: Readonly<Context>, variant?: Variant): PlanEntry => {
  const key = layerKey(layer, variant);
  const identity = identityAt(context.identities, `${layer.name}@${key}`);
  const shared = {
    below: closureOf(layer.name).map((name) => {
      const lowerKey = layerKey(layerNamed(name), variant);
      return {
        identity: identityAt(context.identities, `${name}@${lowerKey}`),
        key: lowerKey,
        layer: name,
      };
    }),
    build: !context.published.has(`${layer.name}@${key}#${identity}`),
    identity,
    key,
    layer: layer.name,
  };
  if (!variant) {
    return Object.assign(shared, { runner: SHARED_RUNNER });
  }
  const platform = PLATFORMS[variant.platform];
  const placed = { runner: platform.runner, variant: variant.id };
  if (platform.os === "linux") {
    return Object.assign(shared, placed, { container: context.container });
  }
  return Object.assign(shared, placed);
};

/** The entries of one layer: one for every key, but those of a blocked platform. */
const entriesOf = (
  layer: LayerSpec,
  context: Readonly<Context>,
  blocked: Readonly<Set<string>>,
): PlanEntry[] => {
  if (layer.scope === "all") {
    return [entryOf(layer, context)];
  }
  return variantsOf(layer, blocked).map((variant) => entryOf(layer, context, variant));
};

/**
 * The jobs of the build workflow, by layer: each layer for each key, but those of a blocked
 * platform. `published` holds `<layer>@<key>#<identity>` of each layer already published, which
 * is reused rather than built.
 */
export const plan = (
  identities: Readonly<Map<string, string>>,
  published: Readonly<Set<string>>,
  placement: Readonly<Placement>,
): Record<LayerName, PlanEntry[]> => {
  const blocked = new Set<string>(placement.blocked.map((entry) => entry.platform));
  const context = { container: placement.container, identities, published };
  const of = (name: LayerName): PlanEntry[] => entriesOf(layerNamed(name), context, blocked);
  return {
    base: of("base"),
    dictionaries: of("dictionaries"),
    fonts: of("fonts"),
    icu: of("icu"),
    kde: of("kde"),
    media: of("media"),
    qt: of("qt"),
    "qt-tools": of("qt-tools"),
    qtpdf: of("qtpdf"),
    toolchain: of("toolchain"),
  };
};

/** Refuses a probe that lacks one of the four runners: every identity needs its platform's. */
export const checkProbed = (probed: Readonly<Probed>, where: string): void => {
  const missing = [
    ...(["windows-x64", "windows-arm64"] as const).filter((platform) => !probed.msvc[platform]),
    ...(["linux-x64", "linux-arm64"] as const).filter((platform) => !probed.apt[platform]),
  ];
  if (missing.length > NONE) {
    throw new RefusalError(
      `${where} has no probe of ${missing.join(", ")}: pass the result of every probe job`,
    );
  }
};

const main = async (args: readonly string[]): Promise<Record<LayerName, PlanEntry[]>> => {
  const { values } = parseArgs({ args: [...args], options: { probed: { type: "string" } } });
  const { probed: path } = values;
  if (typeof path !== "string") {
    throw new RefusalError(USAGE);
  }
  const probed = parseProbed(await file(path).text(), path);
  checkProbed(probed, path);
  const [pins, env, blocked] = await Promise.all([
    readPins("pins", { forBuild: true }),
    readEnvironment(),
    readBlocked(),
  ]);
  const identities = await allIdentities({ env, pins, probed, repoRoot: "." });
  return plan(identities, new Set(), { blocked, container: env.linuxContainer });
};

if (import.meta.main) {
  try {
    const planned = await main(process.argv.slice(FIRST_ARGUMENT));
    process.stdout.write(`${JSON.stringify(planned, asIs, INDENT)}\n`);
  } catch (error) {
    process.stderr.write(`plan: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
