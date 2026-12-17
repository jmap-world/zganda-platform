// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type Component,
  type Environment,
  type LayerName,
  readEnvironment,
  readPins,
} from "./pins";
import { PLATFORMS, type PlatformId } from "./platform";
import {
  type PlanEntry,
  type PlatformPlan,
  type Stored,
  type VariantChoice,
  layersLeftOut,
  planData,
  planPlatform,
} from "./plan-platform";
import { type Probed, parseProbed } from "./probe";
import { RefusalError, jsonText, messageOf } from "./lib";
import { allIdentities } from "./identity";
import { file } from "bun";
import { parseArgs } from "node:util";
import process from "node:process";
import { publishedIdentities } from "./oci";
import { readingGhcr } from "./publish/ghcr";

export {
  type PlanEntry,
  type PlanSources,
  type Placement,
  type PlatformPlan,
  type Stored,
  type VariantChoice,
  type VariantPlan,
  layersLeftOut,
  planData,
  planPlatform,
} from "./plan-platform";

/**
 * Plans one platform's jobs, or those of the layers of every platform, and prints the plan as
 * JSON. A cold plan builds every layer and looks nothing up; otherwise `--published` reuses the
 * layers GHCR holds at their identities.
 */

const USAGE = [
  "usage: bun src/plan.ts --platform <id> [--variant <id>|all|none] --probed <file>",
  "         [--published] [--artifacts] [--cold]",
  "       bun src/plan.ts --data [--published] [--artifacts] [--cold]",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;

/** The platforms whose identities hold what a probe of their runner read. */
const PROBED = {
  apt: ["linux-x64", "linux-arm64"],
  msvc: ["windows-x64", "windows-arm64"],
} as const;

/** Refuses a probe that lacks the probe of one of the platforms' runners: their identities need it. */
export const checkProbed = (
  probed: Readonly<Probed>,
  where: string,
  platforms: readonly PlatformId[],
): void => {
  const missing = [
    ...PROBED.msvc.filter((platform) => platforms.includes(platform) && !probed.msvc[platform]),
    ...PROBED.apt.filter((platform) => platforms.includes(platform) && !probed.apt[platform]),
  ];
  if (missing.length > NONE) {
    throw new RefusalError(
      `${where} has no probe of ${missing.join(", ")}: pass the result of the probe job of each`,
    );
  }
};

/** The layers to leave out, said on stderr so that a run shows why they have no jobs. */
const reportLeftOut = (pins: readonly Pick<Component, "layers">[]): LayerName[] => {
  const leftOut = layersLeftOut(pins);
  if (leftOut.length > NONE) {
    process.stderr.write(`plan: leaving out layers with nothing to build: ${leftOut.join(", ")}\n`);
  }
  return leftOut;
};

/**
 * Which layers are stored: in a plan that looks in GHCR, each layer GHCR holds at the identity
 * computed for it, with an attestation that verifies; otherwise none. Only the tags of those
 * identities are read: the registry keeps every layer ever pushed.
 */
const storedOf = async (
  identities: Readonly<Map<string, string>>,
  published: boolean,
): Promise<Stored> => {
  if (!published) {
    return (): boolean => false;
  }
  const found = await readingGhcr("finding the published layers", async () => {
    const tags = await publishedIdentities({ wanted: identities });
    return tags;
  });
  return (layer) => found.has(`${layer.layer}@${layer.key}#${layer.identity}`);
};

/** The platform with this id, or a refusal naming them all. */
const platformIdOf = (id: string): PlatformId => {
  const found = Object.values(PLATFORMS).find((platform) => platform.id === id);
  if (!found) {
    throw new RefusalError(
      `unknown platform \`${id}\`: use one of ${Object.keys(PLATFORMS).join(", ")}`,
    );
  }
  return found.id;
};

/** One platform to plan: its id, the variants chosen, and the file of its runner's probe. */
interface PlatformRequest {
  readonly platform: PlatformId;
  readonly variant: VariantChoice;
  readonly probed: string;
}

/** What the command was asked: one platform, or the data layers alone when `platform` is absent. */
interface Request {
  /** Whether the plan looks in GHCR; never in a cold plan. */
  readonly published: boolean;
  readonly platform?: PlatformRequest;
}

const OPTIONS = {
  artifacts: { type: "boolean" },
  cold: { type: "boolean" },
  data: { type: "boolean" },
  platform: { type: "string" },
  probed: { type: "string" },
  published: { type: "boolean" },
  variant: { type: "string" },
} as const;

/** The platform the arguments name, with the variants chosen and the probe's file. */
const platformRequestOf = (
  values: Readonly<{ platform?: string; probed?: string; variant?: string }>,
): PlatformRequest => {
  const { platform, probed, variant = "all" } = values;
  if (typeof platform !== "string" || typeof probed !== "string") {
    throw new RefusalError(USAGE);
  }
  return { platform: platformIdOf(platform), probed, variant };
};

/**
 * The command's arguments, checked. `--artifacts` is accepted and adds nothing yet: GHCR is the
 * one place stored layers are looked for.
 */
const requestOf = (args: readonly string[]): Request => {
  const { values } = parseArgs({ args: [...args], options: OPTIONS });
  const looks = values.published === true || values.artifacts === true;
  if (values.cold === true && looks) {
    throw new RefusalError(`a cold plan looks nothing up\n${USAGE}`);
  }
  const published = values.published === true;
  if (values.data !== true) {
    return { platform: platformRequestOf(values), published };
  }
  if (Object.hasOwn(values, "platform") || Object.hasOwn(values, "probed")) {
    throw new RefusalError(USAGE);
  }
  return { published };
};

/** The probes in a file, refused unless the platform's runner's is there when it needs one. */
const readChecked = async (path: string, platform: PlatformId): Promise<Probed> => {
  const probed = parseProbed(await file(path).text(), path);
  checkProbed(probed, path, [platform]);
  return probed;
};

/** The data layers' plan, which needs no probe: their identities hold no platform's. */
const planDataCommand = async (
  sources: Readonly<{ env: Environment; pins: readonly Component[] }>,
  published: boolean,
): Promise<PlanEntry[]> => {
  const leftOut = reportLeftOut(sources.pins);
  const probed = { apt: {}, msvc: {} };
  const { env, pins } = sources;
  const identities = await allIdentities({ env, pins, platforms: [], probed, repoRoot: "." });
  const stored = await storedOf(identities, published);
  return planData(identities, stored).filter((entry) => !leftOut.includes(entry.layer));
};

/** One platform's plan, from the identities of that platform alone. */
const planPlatformCommand = async (
  sources: Readonly<{ env: Environment; pins: readonly Component[] }>,
  wanted: Readonly<PlatformRequest>,
  published: boolean,
): Promise<PlatformPlan> => {
  const leftOut = reportLeftOut(sources.pins);
  const probed = await readChecked(wanted.probed, wanted.platform);
  const platforms = [wanted.platform];
  const { env, pins } = sources;
  const identities = await allIdentities({ env, pins, platforms, probed, repoRoot: "." });
  const stored = await storedOf(identities, published);
  const placement = { container: env.linuxContainer, leftOut };
  return planPlatform(wanted.platform, wanted.variant, { identities, placement, stored });
};

const main = async (args: readonly string[]): Promise<PlatformPlan | PlanEntry[]> => {
  const { platform: wanted, published } = requestOf(args);
  const [pins, env] = await Promise.all([readPins("pins", { forBuild: true }), readEnvironment()]);
  if (!wanted) {
    const planned = await planDataCommand({ env, pins }, published);
    return planned;
  }
  const planned = await planPlatformCommand({ env, pins }, wanted, published);
  return planned;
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
