// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BlockedPlatform, readBlocked } from "./blocked";
import { type Component, type LayerName, readEnvironment, readPins } from "./pins";
import { LAYERS, type LayerSpec, baselineOf, closureOf, layerKey, layerNamed } from "./layers";
import { PLATFORMS, VARIANTS, type Variant } from "./platform";
import { type Probed, parseProbed } from "./probe";
import { RefusalError, jsonText, messageOf } from "./lib";
import { allIdentities } from "./identity";
import { file } from "bun";
import { parseArgs } from "node:util";
import process from "node:process";
import { publishedIdentities } from "./oci";
import { readingGhcr } from "./publish/ghcr";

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
  /**
   * Every layer the build unpacks first, directly beneath or not, in build order, each with
   * whether this run builds it or takes it from GHCR.
   */
  readonly below: readonly {
    readonly layer: LayerName;
    readonly key: string;
    readonly identity: string;
    readonly build: boolean;
  }[];
  /** False when a layer of this identity is published already, and is reused. */
  readonly build: boolean;
}

/** The runner of the layers built once for every platform, which run outside any container. */
const SHARED_RUNNER = PLATFORMS["linux-arm64"].runner;
const USAGE = "usage: bun src/plan.ts --probed <file holding the probes' JSON> [--published]";
const FIRST_ARGUMENT = 2;
const FAILURE = 1;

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
  /** The layers the plan leaves out, which `layersLeftOut` names. */
  readonly leftOut: readonly LayerName[];
}

/**
 * The layers that cannot be built yet: those with no pinned component, and every layer built on
 * one of them. A layer with nothing to install is refused by its build, and a layer above a
 * missing one has nothing to unpack, so neither gets a job.
 */
export const layersLeftOut = (pins: readonly Pick<Component, "layers">[]): LayerName[] => {
  const pinned = new Set(pins.flatMap((entry) => entry.layers));
  const empty = new Set(
    LAYERS.filter((layer) => !pinned.has(layer.name)).map((layer) => layer.name),
  );
  return LAYERS.filter(
    (layer) => empty.has(layer.name) || closureOf(layer.name).some((lower) => empty.has(lower)),
  ).map((layer) => layer.name);
};

/** The layers to leave out, said on stderr so that a run shows why they have no jobs. */
const reportLeftOut = (pins: readonly Pick<Component, "layers">[]): LayerName[] => {
  const leftOut = layersLeftOut(pins);
  if (leftOut.length > NONE) {
    process.stderr.write(`plan: leaving out layers with nothing to build: ${leftOut.join(", ")}\n`);
  }
  return leftOut;
};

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
      const lowerIdentity = identityAt(context.identities, `${name}@${lowerKey}`);
      return {
        build: !context.published.has(`${name}@${lowerKey}#${lowerIdentity}`),
        identity: lowerIdentity,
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
 * is reused rather than built. A layer in `placement.leftOut` has an empty list.
 */
export const plan = (
  identities: Readonly<Map<string, string>>,
  published: Readonly<Set<string>>,
  placement: Readonly<Placement>,
): Record<LayerName, PlanEntry[]> => {
  const blocked = new Set<string>(placement.blocked.map((entry) => entry.platform));
  const context = { container: placement.container, identities, published };
  const of = (name: LayerName): PlanEntry[] => {
    if (placement.leftOut.includes(name)) {
      return [];
    }
    return entriesOf(layerNamed(name), context, blocked);
  };
  return {
    base: of("base"),
    dictionaries: of("dictionaries"),
    fonts: of("fonts"),
    icu: of("icu"),
    kde: of("kde"),
    media: of("media"),
    "qt-base": of("qt-base"),
    "qt-declarative": of("qt-declarative"),
    "qt-rest": of("qt-rest"),
    "qt-tools-base": of("qt-tools-base"),
    "qt-tools-rest": of("qt-tools-rest"),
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

/**
 * `<layer>@<key>#<identity>` of each layer GHCR holds at the identity the plan computed for it,
 * with an attestation that verifies, when the plan reuses published layers; none otherwise. Only
 * the tags of those identities are read: the registry keeps every layer ever pushed.
 */
const publishedOf = async (
  identities: Readonly<Map<string, string>>,
  wanted: boolean,
): Promise<Set<string>> => {
  if (!wanted) {
    return new Set();
  }
  const published = await readingGhcr("finding the published layers", async () => {
    const found = await publishedIdentities({ wanted: identities });
    return found;
  });
  return published;
};

/** The probes in a file, refused unless every runner's is there. */
const readChecked = async (path: string): Promise<Probed> => {
  const probed = parseProbed(await file(path).text(), path);
  checkProbed(probed, path);
  return probed;
};

const main = async (args: readonly string[]): Promise<Record<LayerName, PlanEntry[]>> => {
  const { values } = parseArgs({
    args: [...args],
    options: { probed: { type: "string" }, published: { type: "boolean" } },
  });
  const { probed: path } = values;
  if (typeof path !== "string") {
    throw new RefusalError(USAGE);
  }
  const probed = await readChecked(path);
  const [pins, env, blocked] = await Promise.all([
    readPins("pins", { forBuild: true }),
    readEnvironment(),
    readBlocked(),
  ]);
  const identities = await allIdentities({ env, pins, probed, repoRoot: "." });
  const leftOut = reportLeftOut(pins);
  const published = await publishedOf(identities, values.published === true);
  return plan(identities, published, { blocked, container: env.linuxContainer, leftOut });
};

if (import.meta.main) {
  try {
    const planned = await main(process.argv.slice(FIRST_ARGUMENT));
    process.stdout.write(jsonText(planned));
  } catch (error) {
    process.stderr.write(`plan: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
