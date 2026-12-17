// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Component,
  type Environment,
  type LayerName,
  readEnvironment,
  readPins,
} from "./pins";
import {
  type ComponentRecord,
  type LayerBuild,
  compilersOf,
  componentRecords,
  layerComponents,
} from "./build-steps";
import {
  type Computed,
  archiveName,
  checkIdentity,
  checkPlannedProbe,
  identitiesBelow,
  probeHost,
  recordName,
} from "./build-inputs";
import { type Flags, type Toolchain, flagsFor } from "./flags";
import { type FlagsView, compiledFor, recipeOf } from "./recipes";
import { HOOKS, type LayerHook } from "./layers/index";
import { type LayerSpec, builtAs, layerKey } from "./layers";
import { type Probed, gatherInputs, identityOf } from "./identity";
import { RefusalError, jsonText } from "./lib";
import { type Variant, hostPlatform } from "./platform";
import { addedFiles, packLayer, snapshot } from "./archive";
import { buildAll, finish } from "./build-finish";
import { checkHost, pythonOf, sdkOf } from "./host-checks";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import { toolchainOf } from "./toolchain";
import { write } from "bun";

/** What a layer was built from and what it produced, written beside its archive. */
export interface LayerRecord {
  readonly layer: LayerName;
  readonly key: string;
  readonly identity: string;
  readonly archiveSha256: string;
  readonly epoch: number;
  readonly components: readonly ComponentRecord[];
  /** The variant's flags; empty for a layer of every platform, which compiles nothing. */
  readonly flags: FlagsView;
  /** The identity's environment, the installed apt packages and the MSVC versions included. */
  readonly environment: Readonly<Record<string, string>>;
  /** The compilers, `cc` and `cxx`, each as the version it reports. */
  readonly tools: Readonly<Record<string, string>>;
  /**
   * Whether the layer was built against the identity a plan computed, on a host that passed its
   * checks. Only such a layer is published: one built by hand may differ from its identity.
   */
  readonly planned: boolean;
}

/**
 * What the plan computed a layer's identity from: the identity, and the probes of the runners,
 * so that a build whose identity differs can name the versions that differ.
 */
export interface Plan {
  readonly identity: string;
  readonly probed: Probed;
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
  /** The identity the plan computed, which this build must match, and the probe it came from. */
  readonly plan?: Plan;
  /** The toolchain layer's programs; by default, those in `deps`. */
  readonly toolchain?: Toolchain;
}

interface Sources {
  readonly pins: readonly Component[];
  readonly env: Environment;
}

const NO_FLAGS: Flags = { cflags: [], cxxflags: [], env: {}, ldflags: [], rustflags: [] };
const NONE = 0;

/** The variant a layer is built as here: none for a layer of every platform, refused elsewhere. */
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

/** Where the layer is built, with the plan's probe checked to hold this platform's. */
const targetOf = (request: BuildRequest): Readonly<{ built?: Variant }> => {
  const target = builtHere(request);
  if (request.plan) {
    checkPlannedProbe(request.plan.probed, target.built);
  }
  return target;
};

/** The identity and environment the plan computed, from the plan's probe. */
const plannedOf = async (
  request: BuildRequest,
  sources: Readonly<Sources & { below: Readonly<Record<string, string>> }>,
  plan: Plan,
): Promise<Computed> => {
  const { below, env, pins } = sources;
  const inputs = await gatherInputs(
    request.layer,
    { below, env, pins, probed: plan.probed, repoRoot: request.repoRoot },
    request.variant,
  );
  return { environment: inputs.environment, identity: plan.identity };
};

/**
 * Given the plan, refuses an identity other than the plan's, naming the apt packages or Windows
 * SDK that differ from what the plan's probe saw; then, since a planned build may be published,
 * refuses a machine other than the one its identity describes: another Xcode, or a build tool
 * missing or hidden on PATH.
 */
const checkPlanned = async (
  request: BuildRequest,
  sources: Readonly<Sources & { below: Readonly<Record<string, string>> }>,
  computed: Computed,
): Promise<void> => {
  const { plan } = request;
  if (!plan) {
    return;
  }
  if (plan.identity !== computed.identity) {
    checkIdentity(await plannedOf(request, sources, plan), computed);
  }
  await checkHost(request.layer.name, sources.env, request.variant);
};

/** The identity of the layer and its environment, checked against the plan's when given. */
const identityFor = async (
  request: BuildRequest,
  sources: Sources,
  built?: Variant,
): Promise<Computed> => {
  const { layer, variant, repoRoot } = request;
  const { env, pins } = sources;
  const [below, probed] = await Promise.all([
    identitiesBelow(layer, request.deps, variant),
    probeHost(layer.name, env, built),
  ]);
  const inputs = await gatherInputs(layer, { below, env, pins, probed, repoRoot }, variant);
  const computed = { environment: inputs.environment, identity: identityOf(inputs) };
  await checkPlanned(request, { below, env, pins }, computed);
  return computed;
};

/** The hooks of one build of a layer: none for a layer without any. */
const hooksOf = (name: LayerName): LayerHook => {
  const { [name]: made } = HOOKS;
  if (made) {
    return made();
  }
  return {};
};

/** The layer's shared build settings: its flags and compilers, where it has a variant. */
const layerBuildOf = async (
  request: BuildRequest,
  env: Environment,
  built?: Variant,
): Promise<LayerBuild> => {
  const shared = {
    cache: request.cache,
    epoch: env.sourceDateEpoch,
    hook: hooksOf(request.layer.name),
    jobs: availableParallelism(),
    layer: request.layer.name,
    prefix: request.deps,
    repoRoot: request.repoRoot,
    work: request.work,
  };
  if (!built) {
    return shared;
  }
  const toolchain = request.toolchain ?? toolchainOf(request.deps, built.platform);
  const context = { buildRoot: request.work, epoch: env.sourceDateEpoch };
  const flags = flagsFor(built, toolchain, Object.assign(context, await sdkOf(built.platform)));
  const compiled = compiledFor(shared.layer, built, { flags, toolchain });
  return Object.assign(shared, { built }, pythonOf(built.platform), compiled);
};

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
  const out = join(request.out, archiveName(layer.name, layerKey(layer, request.variant)));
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
  await finish(build, { components, name: request.layer.name }, before);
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
  const { built } = targetOf(request);
  const sources = await sourcesOf(request, built);
  const { environment, identity } = await identityFor(request, sources, built);
  const build = await layerBuildOf(request, sources.env, built);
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
    planned: Boolean(request.plan),
    tools: await compilersOf(build),
  };
  await write(join(request.out, recordName(layer.name, key)), jsonText(record));
  return record;
};
