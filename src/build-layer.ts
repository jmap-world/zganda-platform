// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Component,
  type Environment,
  type LayerName,
  type Patch,
  componentsOf,
  optionsFor,
  readEnvironment,
  readPins,
  sourceOf,
} from "./pins";
import { type Flags, type Toolchain, flagsFor } from "./flags";
import { type FlagsView, recipeOf } from "./recipes";
import { type LayerBuild, assetKeyOf, compilersOf, layerToolchain } from "./build-steps";
import { type LayerSpec, builtAs, layerKey } from "./layers";
import { type Probed, gatherInputs, identityOf } from "./identity";
import { type Variant, hostPlatform } from "./platform";
import { addedFiles, packLayer, snapshot } from "./archive";
import { buildAll, finish } from "./build-finish";
import { checkIdentity, identitiesBelow, probeHost, recordName } from "./build-inputs";
import { HOOKS } from "./layers/index";
import { RefusalError } from "./lib";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import { write } from "bun";

/** What a layer was built from and what it produced, written beside its archive. */
export interface LayerRecord {
  readonly layer: LayerName;
  readonly key: string;
  readonly identity: string;
  readonly archiveSha256: string;
  readonly epoch: number;
  readonly components: readonly {
    readonly name: string;
    readonly version: string;
    readonly sha256: string;
    readonly options: readonly string[];
    readonly patches: readonly Patch[];
  }[];
  /** The variant's flags; empty for a layer of every platform, which compiles nothing. */
  readonly flags: FlagsView;
  /** The identity's environment, the installed apt and MSVC versions included. */
  readonly environment: Readonly<Record<string, string>>;
  /** The compilers, `cc` and `cxx`, each as the version it reports. */
  readonly tools: Readonly<Record<string, string>>;
}

/** What one layer is built from, and where. */
export interface BuildRequest {
  readonly layer: LayerSpec;
  /** Absent exactly for a layer of every platform. */
  readonly variant?: Variant;
  readonly pinsDir: string;
  readonly repoRoot: string;
  /** The prefix that holds the layers below and their records, and that the build installs into. */
  readonly deps: string;
  readonly out: string;
  readonly work: string;
  readonly cache: string;
  /** The identity the plan computed, which this build must match. */
  readonly identity?: string;
  /** What the plan's probes read, to name the versions that differ when the identities do. */
  readonly planned?: Probed;
  /** The toolchain layer's programs; by default, those in `deps`. */
  readonly toolchain?: Toolchain;
}

interface Sources {
  readonly pins: readonly Component[];
  readonly env: Environment;
}

const NO_FLAGS: Flags = { cflags: [], cxxflags: [], env: {}, ldflags: [], rustflags: [] };
const NONE = 0;
const INDENT = 2;

/** A `JSON.stringify` replacer that changes nothing, so that an indent can follow it. */
const asIs = (_key: string, value: unknown): unknown => value;

/** The components of a layer: those built on the platform, or all of them for every platform. */
const layerComponents = (
  layer: LayerSpec,
  pins: readonly Component[],
  built?: Variant,
): Component[] => {
  if (!built) {
    return pins.filter((entry) => entry.layer === layer.name);
  }
  return componentsOf(layer.name, built.platform, pins);
};

/**
 * The variant a layer is built as on this machine, none for a layer of every platform, refused
 * for another platform.
 */
const builtHere = (request: BuildRequest): Readonly<{ built?: Variant }> => {
  if (request.layer.scope === "all") {
    if (request.variant) {
      throw new RefusalError(
        `layer \`${request.layer.name}\` is built once for every platform: give no variant`,
      );
    }
    return {};
  }
  const built = builtAs(request.layer, request.variant);
  const host = hostPlatform();
  if (built.platform !== host) {
    throw new RefusalError(
      `variant \`${built.id}\` is built on ${built.platform}, natively, and this machine is ${host}`,
    );
  }
  return { built };
};

/** The environment the plan computed the identity with, from the plan's probe, if given. */
const plannedEnvironment = async (
  request: BuildRequest,
  sources: Readonly<Sources & { below: Readonly<Record<string, string>> }>,
  planned: Probed,
): Promise<Readonly<Record<string, string>>> => {
  const { below, env, pins } = sources;
  const inputs = await gatherInputs(
    request.layer,
    { below, env, pins, probed: planned, repoRoot: request.repoRoot },
    request.variant,
  );
  return inputs.environment;
};

/**
 * Refuses an identity that differs from the plan's, naming the apt or MSVC versions that differ
 * when the plan's probe is given.
 */
const checkAgainstPlan = async (
  request: BuildRequest,
  sources: Readonly<Sources & { below: Readonly<Record<string, string>> }>,
  computed: Readonly<{ identity: string; environment: Readonly<Record<string, string>> }>,
): Promise<void> => {
  const { identity, planned } = request;
  if (typeof identity !== "string" || identity === computed.identity) {
    return;
  }
  if (planned) {
    const environment = await plannedEnvironment(request, sources, planned);
    checkIdentity({ environment, identity }, computed);
  }
  checkIdentity({ identity }, computed);
};

/** The identity of the layer, checked against the plan's, with its environment. */
const identityFor = async (
  request: BuildRequest,
  sources: Sources,
  built?: Variant,
): Promise<Readonly<{ identity: string; environment: Readonly<Record<string, string>> }>> => {
  const { layer, variant, repoRoot } = request;
  const { env, pins } = sources;
  const [below, probed] = await Promise.all([
    identitiesBelow(layer, request.deps, variant),
    probeHost(layer.name, env, built),
  ]);
  const inputs = await gatherInputs(layer, { below, env, pins, probed, repoRoot }, variant);
  const computed = { environment: inputs.environment, identity: identityOf(inputs) };
  await checkAgainstPlan(request, { below, env, pins }, computed);
  return computed;
};

/** The layer's shared build settings: the variant's flags and toolchain, where it has a variant. */
const layerBuildOf = (request: BuildRequest, env: Environment, built?: Variant): LayerBuild => {
  const shared = {
    cache: request.cache,
    epoch: env.sourceDateEpoch,
    hook: HOOKS[request.layer.name] ?? {},
    jobs: availableParallelism(),
    prefix: request.deps,
    repoRoot: request.repoRoot,
    work: request.work,
  };
  if (!built) {
    return shared;
  }
  const toolchain = request.toolchain ?? layerToolchain(request.deps, built.platform);
  const flags = flagsFor(built, toolchain, { buildRoot: request.work, epoch: env.sourceDateEpoch });
  return Object.assign(shared, { built, flags, toolchain });
};

/** What the record says of each component. */
const componentRecords = (
  components: readonly Component[],
  built?: Variant,
): LayerRecord["components"] =>
  components.map((entry) => {
    const record = {
      name: entry.name,
      options: [...entry.options],
      patches: entry.patches,
      sha256: sourceOf(entry, assetKeyOf(built)).sha256,
      version: entry.version,
    };
    if (built) {
      record.options = optionsFor(entry, built);
    }
    return record;
  });

/** Packs the files the build added to the prefix and returns the archive's SHA-256. */
const packAdded = async (
  request: BuildRequest,
  build: LayerBuild,
  before: Readonly<Map<string, string>>,
): Promise<string> => {
  const { layer, deps } = request;
  const files = await addedFiles(before, deps);
  if (files.length === NONE) {
    throw new RefusalError(`layer \`${layer.name}\` installed nothing into ${deps}`);
  }
  await mkdir(request.out, { recursive: true });
  const out = join(request.out, `${layer.name}-${layerKey(layer, request.variant)}.tar.gz`);
  const packed = await packLayer({
    epoch: build.epoch,
    files,
    layer: layer.name,
    out,
    prefix: deps,
  });
  return packed.sha256;
};

/** Builds every component into the prefix, then checks and packs what they added. */
const buildAndPack = async (
  request: BuildRequest,
  build: LayerBuild,
  components: readonly Component[],
): Promise<string> => {
  const before = await snapshot(request.deps);
  await buildAll(build, components);
  await finish(build, request.layer.name, before);
  const packed = await packAdded(request, build, before);
  return packed;
};

/** Reads the pins and refuses a component without a recipe before anything is built. */
const sourcesOf = async (
  request: BuildRequest,
  built?: Variant,
): Promise<Sources & { readonly components: readonly Component[] }> => {
  const [pins, env] = await Promise.all([
    readPins(request.pinsDir, { forBuild: true }),
    readEnvironment(request.pinsDir),
  ]);
  const components = layerComponents(request.layer, pins, built);
  for (const entry of components) {
    recipeOf(entry);
  }
  return { components, env, pins };
};

/**
 * Builds one layer into `deps`, on the layers below that are already there, packs the files it
 * added into `<out>/<layer>-<key>.tar.gz`, and writes its record beside the archive. Every
 * component is checked to have a recipe, and the identity to match the plan's, before anything is
 * built.
 */
export const buildLayer = async (request: BuildRequest): Promise<LayerRecord> => {
  const { layer } = request;
  const { built } = builtHere(request);
  const sources = await sourcesOf(request, built);
  const { environment, identity } = await identityFor(request, sources, built);
  const build = layerBuildOf(request, sources.env, built);
  const archiveSha256 = await buildAndPack(request, build, sources.components);
  const key = layerKey(layer, request.variant);
  const record: LayerRecord = {
    archiveSha256,
    components: componentRecords(sources.components, built),
    environment,
    epoch: sources.env.sourceDateEpoch,
    flags: build.flags ?? NO_FLAGS,
    identity,
    key,
    layer: layer.name,
    tools: await compilersOf(build),
  };
  await write(
    join(request.out, recordName(layer.name, key)),
    `${JSON.stringify(record, asIs, INDENT)}\n`,
  );
  return record;
};
