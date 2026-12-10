// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildRequest, buildLayer } from "./build-layer";
import { LAYER_NAMES, readEnvironment } from "./pins";
import { type LayerSpec, layerNamed } from "./layers";
import { RefusalError, messageOf } from "./lib";
import { hostPlatform, variantById } from "./platform";
import { buildPathsOf } from "./build-paths";
import { checkHost } from "./host-checks";
import { file } from "bun";
import { parseArgs } from "node:util";
import { parseProbed } from "./probe";
import path from "node:path";
import process from "node:process";

export { type BuildRequest, type LayerRecord, type Plan, buildLayer } from "./build-layer";
export { probeHost } from "./build-inputs";

const USAGE =
  "usage: bun src/build.ts layer <layer> [--variant <id>] [--identity <hex> --probed <file>] --out <dir> [--cache <dir>] [--deps <the prefix>] [--work <the work directory>]";
const FIRST_ARGUMENT = 2;
const NONE = 0;
const FAILURE = 1;

const OPTIONS = {
  cache: { type: "string" },
  deps: { type: "string" },
  identity: { type: "string" },
  out: { type: "string" },
  probed: { type: "string" },
  variant: { type: "string" },
  work: { type: "string" },
} as const;

type Values = Readonly<Partial<Record<keyof typeof OPTIONS, string>>>;

const layerOf = (name: string): LayerSpec => {
  const found = LAYER_NAMES.find((candidate) => candidate === name);
  if (!found) {
    throw new RefusalError(`unknown layer \`${name}\`: use one of ${LAYER_NAMES.join(", ")}`);
  }
  return layerNamed(found);
};

/** An absolute directory, with forward slashes. */
const absolute = (value: string): string => path.resolve(value).replaceAll("\\", "/");

const DRIVE_LETTER = /^[A-Za-z]:/u;

/** An absolute path as two spellings of one directory compare it: a drive letter has no case. */
export const comparable = (value: string): string =>
  value.replace(DRIVE_LETTER, (drive) => drive.toLowerCase());

/**
 * The fixed prefix or work directory, which `--deps` or `--work` may name but not move: a layer
 * built elsewhere would hold other paths, and its archive other bytes.
 */
const fixed = (value: string | undefined, option: string, where: string): string => {
  if (typeof value === "string" && comparable(absolute(value)) !== comparable(where)) {
    throw new RefusalError(
      `layers are built in ${where} on this system, not in ${absolute(value)}: unpack the layers below and their records into the prefix, and leave out \`--${option}\``,
    );
  }
  return where;
};

/** The variant of a layer built per platform or variant; a layer of every platform has none. */
const variantPart = (layer: LayerSpec, values: Values): Pick<BuildRequest, "variant"> => {
  const { variant } = values;
  if (layer.scope === "all") {
    if (typeof variant === "string") {
      throw new RefusalError(
        `layer \`${layer.name}\` is built once for every platform: give no \`--variant\``,
      );
    }
    return {};
  }
  if (typeof variant !== "string") {
    throw new RefusalError(
      `layer \`${layer.name}\` is built per ${layer.scope}: give \`--variant\``,
    );
  }
  return { variant: variantById(variant) };
};

/** The identity the plan computed and the probe it computed it from, which come together. */
const planPart = async (values: Values): Promise<Pick<BuildRequest, "plan">> => {
  const { identity, probed } = values;
  if (typeof identity !== typeof probed) {
    throw new RefusalError(
      "give `--identity` and `--probed` together: a build whose identity differs from the plan's names the versions that differ from the plan's probe",
    );
  }
  if (typeof identity !== "string" || typeof probed !== "string") {
    return {};
  }
  const text = await file(probed).text();
  return { plan: { identity, probed: parseProbed(text, probed) } };
};

/** The build request the command line describes. */
export const requestOf = async (args: readonly string[]): Promise<BuildRequest> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: OPTIONS,
  });
  const [command, name = "", ...rest] = positionals;
  if (command !== "layer" || name === "" || rest.length > NONE) {
    throw new RefusalError(USAGE);
  }
  const layer = layerOf(name);
  const chosen = variantPart(layer, values);
  const paths = buildPathsOf((chosen.variant ?? { platform: hostPlatform() }).platform);
  if (typeof values.out !== "string") {
    throw new RefusalError(`\`--out\` is required; ${USAGE}`);
  }
  return Object.assign(chosen, await planPart(values), {
    cache: absolute(values.cache ?? "build/sources"),
    deps: fixed(values.deps, "deps", paths.prefix),
    layer,
    out: absolute(values.out),
    pinsDir: "pins",
    repoRoot: ".",
    work: fixed(values.work, "work", paths.work),
  });
};

/**
 * Refuses a planned build, one that may be published, on a machine other than the one its
 * identity describes: another Xcode, or a build tool missing or hidden on PATH.
 */
const checkPlanned = async (request: Readonly<BuildRequest>): Promise<void> => {
  if (request.plan) {
    const env = await readEnvironment(request.pinsDir);
    await checkHost(request.layer.name, env, request.variant);
  }
};

if (import.meta.main) {
  try {
    const request = await requestOf(process.argv.slice(FIRST_ARGUMENT));
    await checkPlanned(request);
    const record = await buildLayer(request);
    process.stdout.write(`built ${record.layer}@${record.key}, identity ${record.identity}\n`);
  } catch (error) {
    process.stderr.write(`build: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
