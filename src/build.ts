// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildRequest, buildLayer } from "./build-layer";
import { type LayerSpec, layerKey, layerNamed } from "./layers";
import { type Probed, parseProbed } from "./probe";
import { RefusalError, messageOf } from "./lib";
import { LAYER_NAMES } from "./pins";
import { file } from "bun";
import { parseArgs } from "node:util";
import path from "node:path";
import process from "node:process";
import { variantById } from "./platform";

export { type BuildRequest, type LayerRecord, buildLayer } from "./build-layer";
export { probeHost } from "./build-inputs";

const USAGE =
  "usage: bun src/build.ts layer <layer> [--variant <id>] [--identity <hex>] [--probed <file>] --deps <dir> --out <dir> [--work <dir>] [--cache <dir>]";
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

/** The plan's probe, from the JSON file `--probed` names. */
const readPlanned = async (where: string): Promise<Probed> => {
  const text = await file(where).text();
  return parseProbed(text, where);
};

/** An absolute directory, with forward slashes, from an option or its default. */
const directory = (value: string | undefined, option: string): string => {
  if (typeof value !== "string") {
    throw new RefusalError(`\`--${option}\` is required; ${USAGE}`);
  }
  return path.resolve(value).replaceAll("\\", "/");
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

/** The identity the plan computed, and the probe it computed it from, when given. */
const plannedPart = async (values: Values): Promise<Pick<BuildRequest, "identity" | "planned">> => {
  const found: { identity?: string; planned?: Probed } = {};
  if (typeof values.identity === "string") {
    found.identity = values.identity;
  }
  if (typeof values.probed === "string") {
    found.planned = await readPlanned(values.probed);
  }
  return found;
};

/** The build request the command line describes. */
const requestOf = async (args: readonly string[]): Promise<BuildRequest> => {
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
  const key = layerKey(layer, chosen.variant);
  return Object.assign(chosen, await plannedPart(values), {
    cache: directory(values.cache ?? "build/sources", "cache"),
    deps: directory(values.deps, "deps"),
    layer,
    out: directory(values.out, "out"),
    pinsDir: "pins",
    repoRoot: ".",
    work: directory(values.work ?? `build/work/${layer.name}-${key}`, "work"),
  });
};

if (import.meta.main) {
  try {
    const request = await requestOf(process.argv.slice(FIRST_ARGUMENT));
    const record = await buildLayer(request);
    process.stdout.write(`built ${record.layer}@${record.key}, identity ${record.identity}\n`);
  } catch (error) {
    process.stderr.write(`build: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
