// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The commands the workflows run to release: pushing a layer, deciding and releasing one
 * variant, recording what each variant and platform came to, the cold rebuild's comparisons and
 * holds, and the stall check. The workflows hold no logic of their own beyond calling these.
 */

import { REPO, layerTag, pushLayer, verifyAttestation } from "../oci";
import { RefusalError, messageOf } from "../lib";
import { USAGE, actionsVariable, optionsOf, repositoryUrl, runUrl, summarise } from "./cli-args";
import { archiveName, recordName } from "../build-inputs";
import { compareLayer, reportHolds, writeCompared } from "./cold";
import { decideVariantRun, readDecision } from "./variant";
import { moveVariantTag, pushVariantIndex } from "./release";
import { openHolds, platformStall, variantStall } from "./stall";
import {
  outcomeOf,
  platformStatusFrom,
  pushPlatformStatus,
  pushVariantStatus,
  readPlatformStatuses,
  readReproStatus,
  readVariantStatus,
  readVariantStatuses,
  variantRecord,
} from "./status";
import { checkLayers } from "../smoke/variant-layers";
import { currentRun } from "./current";
import { ensureLayerRecord } from "./layer-record";
import { join } from "node:path/posix";
import { layerNameOf } from "../layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { readBelow } from "../below";
import { variantById } from "../platform";

const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;

/** The positional arguments of a command that takes exactly `count`. */
const positionalsOf = (args: readonly string[], count: number): string[] => {
  if (args.length !== count || args.some((arg) => arg === "" || arg.startsWith("--"))) {
    throw new RefusalError(USAGE);
  }
  return [...args];
};

/** The layer, key and identity a command's options name. */
const layerOf = (
  options: Readonly<Map<string, string>>,
): { layer: ReturnType<typeof layerNameOf>; key: string; identity: string } => ({
  identity: options.get("identity") ?? "",
  key: options.get("key") ?? "",
  layer: layerNameOf(options.get("layer") ?? ""),
});

/**
 * The step outputs that name what was pushed, for its attestations: its digest, and the name
 * that `REPO` holds, so that a workflow does not write the repository's name again.
 */
const pushedOutputs = (digest: string): string => `digest=${digest}\nname=${REPO}`;

/** Pushes the layer a build job uploaded and returns its digest and name as step outputs. */
const pushBuiltLayer = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["dir", "layer", "key", "identity"]);
  const { identity, key, layer } = layerOf(options);
  const dir = options.get("dir") ?? "";
  const digest = await pushLayer({
    archive: join(dir, archiveName(layer, key)),
    identity,
    record: join(dir, recordName(layer, key)),
    tag: layerTag(layer, key, identity),
  });
  return pushedOutputs(digest);
};

/**
 * Makes sure the record of a pushed layer is found as a build looks for it, listing it in the
 * layer's referrers index again while it is missing; the job fails when it stays missing.
 */
const ensureRecord = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["dir", "layer", "key", "digest"]);
  const layer = layerNameOf(options.get("layer") ?? "");
  const key = options.get("key") ?? "";
  const digest = options.get("digest") ?? "";
  const { digest: record, repaired } = await ensureLayerRecord(
    digest,
    join(options.get("dir") ?? "", recordName(layer, key)),
  );
  if (repaired) {
    return `${REPO}@${digest} had lost its record ${record} from its referrers index, which now lists it again`;
  }
  return `${REPO}@${digest} has its record ${record} attached`;
};

/** Decides one variant from its layers, smoke test and SBOMs, refusing layers not its own. */
const decide = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["variant", "layers", "smoke", "sbom", "out"]);
  const variant = variantById(options.get("variant") ?? "").id;
  const layers = await readBelow(options.get("layers") ?? "");
  checkLayers(layers, variant);
  const outputs = await decideVariantRun({
    layers,
    out: options.get("out") ?? "",
    revision: actionsVariable("GITHUB_SHA"),
    runId: actionsVariable("GITHUB_RUN_ID"),
    sbom: options.get("sbom") ?? "",
    smoke: options.get("smoke") ?? "",
    source: repositoryUrl(),
    variant,
  });
  return outputs;
};

/**
 * Verifies an artefact's attestation; with `--tag <variant>`, then moves the variant's tag to
 * it, which is the last step of a release.
 */
const verify = async (args: readonly string[]): Promise<string> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: { tag: { type: "string" } },
  });
  const [digest = ""] = positionalsOf(positionals, ONE);
  if (typeof values.tag === "string") {
    await moveVariantTag(digest, variantById(values.tag).id);
    return `verified ${REPO}@${digest} and moved ${values.tag} to it`;
  }
  await verifyAttestation(`${REPO}@${digest}`);
  return `verified ${REPO}@${digest}`;
};

/**
 * Records what a variant's run came to, from its decision and its release job's result, keeping
 * when it last passed; a variant held or failed then fails the job, so that its run is red.
 */
const variantStatus = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["variant", "decision", "released"]);
  const variant = variantById(options.get("variant") ?? "").id;
  const [decision] = await readDecision(options.get("decision") ?? "", variant);
  const { reason, state } = outcomeOf(decision, options.get("released") ?? "");
  const record = variantRecord(await readVariantStatus(variant), {
    at: new Date().toISOString(),
    reason,
    run: runUrl(),
    state,
    variant,
  });
  await pushVariantStatus(record);
  if (state === "held" || state === "failed") {
    throw new RefusalError(`${variant} is ${state}: ${reason}`);
  }
  return `variant-status-${variant}: ${state}: ${reason}`;
};

/**
 * Records that a platform's run reached its end, whatever its variants came to. The platform is
 * checked before the run is read, so that a wrong name is refused as such.
 */
const platformStatus = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["platform"]);
  const at = new Date().toISOString();
  const { platform } = platformStatusFrom({ at, platform: options.get("platform") }, "--platform");
  await pushPlatformStatus({ at, platform, run: runUrl() });
  return `platform-status-${platform}: reported`;
};

/** Compares one rebuilt layer with the stored one and writes the result. */
const compare = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["layer", "key", "identity", "artifacts", "out"]);
  const compared = await compareLayer(layerOf(options), options.get("artifacts") ?? "");
  await writeCompared(compared, options.get("out") ?? "");
  const name = `${compared.layer}@${compared.key}`;
  if (!compared.compared) {
    return `${name}: nothing is stored at ${compared.identity}`;
  }
  return [`${name}: ${String(compared.paths.length)} paths differ`, ...compared.paths].join("\n");
};

/**
 * Pushes the holds after a cold run and summarises them, refusing a run in which a layer differs
 * or nothing was compared.
 */
const holds = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["compared", "summary"]);
  const reported = await reportHolds({
    compared: options.get("compared") ?? "",
    run: runUrl(),
    summary: options.get("summary") ?? "",
  });
  return reported;
};

/** Each check of the stall workflow, by name: the lines that describe a stall. */
const STALLS: Readonly<Record<string, () => Promise<string[]>>> = {
  platform: async () => platformStall(await readPlatformStatuses(), new Date()),
  variant: async () => variantStall(await readVariantStatuses(), new Date()),
};

/** The summary's list of the holds still open, which explain a variant held. */
const holdsText = async (): Promise<string> => {
  const open = openHolds(await readReproStatus());
  if (open.length === NONE) {
    return "";
  }
  return `### Open holds\n\n${open.map((line) => `- ${line}`).join("\n")}\n\n`;
};

/** The summary of a stall check: its stalls, and for variants the open holds. */
const stallText = async (what: string, found: readonly string[]): Promise<string> => {
  const text = `## Stall: ${what}\n\n${found.map((line) => `- ${line}`).join("\n")}\n\n`;
  if (what !== "variant") {
    return text;
  }
  return `${text}${await holdsText()}`;
};

/**
 * One check of the stall workflow; a stall fails it and is written to the summary. The variant
 * check also lists the cold rebuilds' open holds there, which explain a variant that is held.
 */
const stall = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["check", "summary"]);
  const what = options.get("check") ?? "";
  const { [what]: check } = STALLS;
  if (!check) {
    throw new RefusalError(USAGE);
  }
  const found = await check();
  await summarise(options.get("summary") ?? "", await stallText(what, found));
  if (found.length > NONE) {
    throw new RefusalError(found.join("\n"));
  }
  return `no stall: ${what}`;
};

const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  compare,
  current: async (args) => {
    const options = optionsOf(args, ["variant", "layers", "out"]);
    const variant = variantById(options.get("variant") ?? "").id;
    const layers = await readBelow(options.get("layers") ?? "");
    checkLayers(layers, variant);
    const printed = await currentRun({ layers, out: options.get("out") ?? "", variant });
    return printed;
  },
  "decide-variant": decide,
  "ensure-record": ensureRecord,
  holds,
  "platform-status": platformStatus,
  "push-index": async (args) => {
    const options = optionsOf(args, ["index", "sbom"]);
    const digest = await pushVariantIndex(
      options.get("index") ?? "",
      options.get("sbom") ?? "",
      actionsVariable("GITHUB_RUN_ID"),
    );
    return pushedOutputs(digest);
  },
  "push-layer": pushBuiltLayer,
  stall,
  "variant-status": variantStatus,
  verify,
};

const main = async (args: readonly string[]): Promise<string> => {
  const [name = "", ...rest] = args;
  const { [name]: command } = COMMANDS;
  if (!command) {
    throw new RefusalError(USAGE);
  }
  const printed = await command(rest);
  return printed;
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await main(process.argv.slice(FIRST_ARGUMENT))}\n`);
  } catch (error) {
    process.stderr.write(`publish: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
