// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildPin, buildPinOf } from "./build-pin";
import { type Component, type Environment, type LayerName, componentsOf } from "./pins";
import { type EnvironmentSources, environmentOf } from "./layer-environment";
import { LAYERS, type LayerSpec, baselineOf, builtAs, layerKey, layerNamed } from "./layers";
import { PLATFORMS, type PlatformId, VARIANTS, type Variant } from "./platform";
import { type Repository, readRepository, sumsOf } from "./build-code";
import { CryptoHasher } from "bun";
import type { Probed } from "./probe";
import { RefusalError } from "./lib";
import { isTable } from "./toml-table";

export { BUILD_CODE, BUILD_TOOLS, OS_ONLY } from "./build-code";
export { type BuildPin, buildPinOf } from "./build-pin";
export {
  ENVIRONMENT_KEYS,
  MISE_KEY_PREFIX,
  PACKAGE_KEY_PREFIX,
  TOOL_KEY_PREFIX,
  TOOL_SHA256_SUFFIX,
} from "./layer-environment";
export {
  APT_KEY_PREFIX,
  type AptProbe,
  DPKG_QUERY_FORMAT,
  aptVersionsOf,
  MSVC_KEYS,
  type MsvcProbe,
  type Probed,
  readAptProbe,
  readProbe,
} from "./probe";

/**
 * The version of the way identities are computed. It is hashed into every identity, so that
 * raising it rebuilds every layer: the code that computes identities is not part of their inputs.
 */
export const IDENTITY_SCHEME = 1;

/** Everything a layer's build depends on. Its hash is the layer's identity. */
export interface IdentityInputs {
  readonly scheme: number;
  readonly layer: LayerName;
  readonly key: string;
  readonly pins: readonly BuildPin[];
  /** Repository path → sha256 of the file: the build code its system counts, and its patches. */
  readonly files: Readonly<Record<string, string>>;
  /** `<layer>@<key>` of each layer directly beneath → its identity. */
  readonly below: Readonly<Record<string, string>>;
  readonly environment: Readonly<Record<string, string>>;
}

/** What every identity is computed from. */
export interface IdentitySources {
  readonly pins: readonly Component[];
  readonly env: Environment;
  readonly probed: Probed;
  readonly repoRoot: string;
  /**
   * The platforms whose identities `allIdentities` computes, beside those of the layers of every
   * platform; every platform when absent. A platform's identities depend on no other platform,
   * so only its own probe is needed.
   */
  readonly platforms?: readonly PlatformId[];
}

/** What one layer's identity is computed from: the sources and the identities below it. */
export interface LayerSources extends IdentitySources {
  /** `<layer>@<key>` of each layer directly beneath, as `belowKeys` names them → identity. */
  readonly below: Readonly<Record<string, string>>;
}

/** An object with its keys sorted, so that equal values serialise to equal text. */
const sortedKeys = (_key: string, value: unknown): unknown => {
  if (!isTable(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, value[key]]),
  );
};

/** The SHA-256, in hexadecimal, of the inputs' JSON with every object's keys sorted. */
export const identityOf = (inputs: Readonly<IdentityInputs>): string =>
  new CryptoHasher("sha256").update(JSON.stringify(inputs, sortedKeys)).digest("hex");

/** The `<layer>@<key>` of each layer directly beneath a layer, for one variant. */
export const belowKeys = (layer: LayerSpec, variant?: Variant): string[] => {
  if (layer.scope === "all") {
    return [];
  }
  const built = builtAs(layer, variant);
  return layer.below.map((name) => `${name}@${layerKey(layerNamed(name), built)}`);
};

/** Refuses identities below that are not exactly those of the layers directly beneath. */
const checkBelow = (
  layer: LayerSpec,
  below: Readonly<Record<string, string>>,
  variant?: Variant,
): void => {
  const wanted = belowKeys(layer, variant).toSorted().join(", ") || "none";
  const given = Object.keys(below).toSorted().join(", ") || "none";
  if (wanted !== given) {
    throw new RefusalError(
      `layer \`${layer.name}\` takes the identities below it of ${wanted}, but was given ${given}`,
    );
  }
};

/** Repository path → sha256 of each patch file of the components. */
const patchSums = async (
  components: readonly Component[],
  root: string,
): Promise<Record<string, string>> => {
  const paths = components.flatMap((entry) => entry.patches.map((patch) => patch.file));
  const sums = await sumsOf(root, paths).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new RefusalError(
        `a patch file is missing; the layer's patches are ${paths.join(", ")}`,
        {
          cause: error,
        },
      );
    }
    throw error;
  });
  return sums;
};

interface Context extends EnvironmentSources {
  readonly pins: readonly Component[];
  readonly below: Readonly<Record<string, string>>;
}

/** What every layer's inputs share when all identities are computed. */
interface Shared extends Omit<Context, "below"> {
  readonly platforms: readonly PlatformId[];
}

/** The components of a layer: those built on the platform, or all of them for every platform. */
const layerPins = (layer: LayerName, pins: readonly Component[], built?: Variant): Component[] => {
  if (!built) {
    return pins.filter((entry) => entry.layers.includes(layer));
  }
  return componentsOf(layer, built.platform, pins);
};

/** The build code a layer counts: its system's, or all of it for a layer of every platform. */
const codeFor = (repository: Repository, built?: Variant): Readonly<Record<string, string>> => {
  if (!built) {
    return repository.code;
  }
  return repository.systems[PLATFORMS[built.platform].os];
};

/** The inputs of a layer, built as a variant, or as none for a layer of every platform. */
const inputsOf = async (
  layer: LayerSpec,
  context: Context,
  built?: Variant,
): Promise<IdentityInputs> => {
  const components = layerPins(layer.name, context.pins, built);
  const patches = await patchSums(components, context.repository.root);
  return {
    below: context.below,
    environment: environmentOf(layer.name, context, built),
    files: Object.assign(patches, codeFor(context.repository, built)),
    key: layerKey(layer, built),
    layer: layer.name,
    pins: components.map((entry) => buildPinOf(entry)),
    scheme: IDENTITY_SCHEME,
  };
};

const gatherFrom = async (
  layer: LayerSpec,
  context: Context,
  variant?: Variant,
): Promise<IdentityInputs> => {
  checkBelow(layer, context.below, variant);
  if (layer.scope === "all") {
    const inputs = await inputsOf(layer, context);
    return inputs;
  }
  const inputs = await inputsOf(layer, context, builtAs(layer, variant));
  return inputs;
};

/**
 * Everything a layer's identity is made of, for one variant, or none for a layer of every
 * platform. A platform-scope layer is gathered as its platform's baseline release variant.
 */
export const gatherInputs = async (
  layer: LayerSpec,
  sources: Readonly<LayerSources>,
  variant?: Variant,
): Promise<IdentityInputs> => {
  if (layer.scope === "all" && variant) {
    throw new RefusalError(
      `layer \`${layer.name}\` is built once for every platform: gather it with no variant`,
    );
  }
  const repository = await readRepository(sources.repoRoot);
  const { below, env, pins, probed } = sources;
  const context: Context = { below, env, pins, probed, repository };
  const inputs = await gatherFrom(layer, context, variant);
  return inputs;
};

/**
 * The variant each key of a layer is gathered as, on the platforms named: every variant, or each
 * platform's baseline.
 */
const variantsFor = (layer: LayerSpec, platforms: readonly PlatformId[]): Variant[] => {
  if (layer.scope === "platform") {
    return platforms.map((platform) => baselineOf(platform));
  }
  return VARIANTS.filter((variant) => platforms.includes(variant.platform));
};

/** The identity of a layer below; computing in build order guarantees there is one. */
const identityBelow = (identities: Readonly<Record<string, string>>, key: string): string => {
  const { [key]: found } = identities;
  if (typeof found !== "string") {
    throw new TypeError(`${key} has no identity yet: LAYERS is not in build order`);
  }
  return found;
};

/** The inputs of every key of one layer, with the identities below taken from `identities`. */
const inputsOfLayer = async (
  layer: LayerSpec,
  shared: Shared,
  identities: Readonly<Record<string, string>>,
): Promise<IdentityInputs[]> => {
  const withBelow = (variant?: Variant): Context => ({
    below: Object.fromEntries(
      belowKeys(layer, variant).map((key) => [key, identityBelow(identities, key)]),
    ),
    env: shared.env,
    pins: shared.pins,
    probed: shared.probed,
    repository: shared.repository,
  });
  if (layer.scope === "all") {
    const inputs = await gatherFrom(layer, withBelow());
    return [inputs];
  }
  const inputs = await Promise.all(
    variantsFor(layer, shared.platforms).map(async (variant) => {
      const found = await gatherFrom(layer, withBelow(variant), variant);
      return found;
    }),
  );
  return inputs;
};

/**
 * The identities of the layers, each layer after those beneath it, added to those already
 * computed.
 */
const addInOrder = async (
  layers: readonly LayerSpec[],
  shared: Shared,
  identities: Readonly<Record<string, string>>,
): Promise<Record<string, string>> => {
  const [layer, ...rest] = layers;
  if (!layer) {
    return Object.fromEntries(Object.entries(identities));
  }
  const inputs = await inputsOfLayer(layer, shared, identities);
  const added = Object.fromEntries([
    ...Object.entries(identities),
    ...inputs.map((entry) => [`${entry.layer}@${entry.key}`, identityOf(entry)] as const),
  ]);
  const all = await addInOrder(rest, shared, added);
  return all;
};

/**
 * The identity of every layer, for every key of the platforms `sources.platforms` names and of
 * every platform, as `<layer>@<key>` → identity, in build order.
 */
export const allIdentities = async (
  sources: Readonly<IdentitySources>,
): Promise<Map<string, string>> => {
  const repository = await readRepository(sources.repoRoot);
  const { env, pins, probed } = sources;
  const platforms = sources.platforms ?? Object.values(PLATFORMS).map((platform) => platform.id);
  const identities = await addInOrder(LAYERS, { env, pins, platforms, probed, repository }, {});
  return new Map(Object.entries(identities));
};
