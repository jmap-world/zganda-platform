// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The commands the scheduled workflows run: the nightly's pushes, decision and status, the cold
 * rebuild's comparisons and verdict, and the stall check. The workflows hold no logic of their
 * own beyond calling these.
 */

import { REPO, layerTag, pushLayer, verifyAttestation } from "../oci";
import { RefusalError, inOrder, messageOf } from "../lib";
import { archiveName, recordName } from "../build-inputs";
import { blockedStall, nightlyStall, reproStall } from "./stall";
import { compareLayer, pushVerdict, writeCompared } from "./cold";
import { decideNightly, moveVariantTags, outcomeOf, pushVariantIndex } from "./nightly";
import { pushNightlyStatus, readNightlyStatus, readReproStatus } from "./status";
import { appendFile } from "node:fs/promises";
import { file } from "bun";
import { join } from "node:path/posix";
import { layerNameOf } from "../layer-names";
import { parseArgs } from "node:util";
import process from "node:process";
import { pullLayer } from "./pull";
import { readBelow } from "../below";
import { readBlocked } from "../blocked";

const USAGE = [
  "usage: bun src/publish/cli.ts push-layer --dir <artifact> --layer <name> --key <key> --identity <id>",
  "       bun src/publish/cli.ts verify <digest>",
  "       bun src/publish/cli.ts records <layers.json> <directory>",
  "       bun src/publish/cli.ts decide --plan <plan.json> --smoke <dir> --sbom <dir> --out <dir>",
  "       bun src/publish/cli.ts push-index --index <file> --sbom <dir>",
  "       bun src/publish/cli.ts move-tags <indexes directory>",
  "       bun src/publish/cli.ts nightly-status --decided <state> --tagged <job result> --decision <file>",
  "       bun src/publish/cli.ts compare --layer <name> --key <key> --identity <id> --artifacts <dir> --out <file>",
  "       bun src/publish/cli.ts verdict --compared <dir> --summary <file>",
  "       bun src/publish/cli.ts stall --check nightly|repro|blocked --summary <file>",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;
const TWO = 2;

/** A variable the Actions runner sets, refused when absent. */
const actionsVariable = (name: string): string => {
  const value = process.env[name] ?? "";
  if (value === "") {
    throw new RefusalError(`${name} is not set: run this in a GitHub Actions job`);
  }
  return value;
};

/** The URL of the repository the run belongs to. */
const repositoryUrl = (): string =>
  `${actionsVariable("GITHUB_SERVER_URL")}/${actionsVariable("GITHUB_REPOSITORY")}`;

/** The URL of the workflow run this job belongs to. */
const runUrl = (): string => `${repositoryUrl()}/actions/runs/${actionsVariable("GITHUB_RUN_ID")}`;

/** Where a command writes its job summary: the file the runner names, appended to. */
const summarise = async (path: string, text: string): Promise<void> => {
  await appendFile(path, text);
};

/** The options a command takes, every one required, by name. */
const optionsOf = (
  args: readonly string[],
  names: readonly string[],
): Readonly<Map<string, string>> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...args],
    options: Object.fromEntries(names.map((name) => [name, { type: "string" as const }])),
  });
  const found = new Map(
    names.flatMap((name) => {
      const { [name]: value } = values;
      if (typeof value === "string" && value !== "") {
        return [[name, value] as const];
      }
      return [];
    }),
  );
  if (positionals.length > NONE || names.some((name) => !found.has(name))) {
    throw new RefusalError(USAGE);
  }
  return found;
};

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

/** Takes the records of every layer listed from GHCR, for the SBOM, which needs nothing else. */
const pullRecords = async (args: readonly string[]): Promise<string> => {
  const [list = "", dir = ""] = positionalsOf(args, TWO);
  const layers = await readBelow(list);
  const pulled: string[] = [];
  for await (const name of inOrder(layers, async (layer) => {
    await pullLayer(layer, dir, { recordOnly: true });
    return `${layer.layer}@${layer.key}`;
  })) {
    pulled.push(name);
  }
  return pulled.join("\n");
};

/** The text of a file, or nothing when it does not exist. */
const textIfAny = async (path: string): Promise<string> => {
  const found = file(path);
  if (!(await found.exists())) {
    return "";
  }
  const text = await found.text();
  return text.trim();
};

/**
 * Pushes the nightly's outcome, from its decision and whether the tags moved; a held nightly then
 * fails, so that its run is red.
 */
const nightlyStatus = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["decided", "tagged", "decision"]);
  const { reason, state } = outcomeOf({
    decided: options.get("decided") ?? "",
    reason: await textIfAny(options.get("decision") ?? ""),
    tagged: options.get("tagged") ?? "",
  });
  await pushNightlyStatus({ at: new Date().toISOString(), reason, run: runUrl(), state });
  if (state === "held") {
    throw new RefusalError(`the nightly held the set: ${reason}`);
  }
  return `nightly-status: ${state}: ${reason}`;
};

/** Compares one rebuilt layer with the published one and writes the result. */
const compare = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["layer", "key", "identity", "artifacts", "out"]);
  const compared = await compareLayer(layerOf(options), options.get("artifacts") ?? "");
  await writeCompared(compared, options.get("out") ?? "");
  const name = `${compared.layer}@${compared.key}`;
  if (!compared.compared) {
    return `${name}: nothing is published at ${compared.identity}`;
  }
  return [`${name}: ${String(compared.paths.length)} paths differ`, ...compared.paths].join("\n");
};

/** Pushes the cold run's verdict and summarises it; a hold then fails the run. */
const verdict = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["compared", "summary"]);
  const pushed = await pushVerdict(options.get("compared") ?? "", runUrl());
  await summarise(options.get("summary") ?? "", pushed.summary);
  if (pushed.verdict.state === "hold") {
    throw new RefusalError(`the cold rebuild holds the nightly\n${pushed.summary}`);
  }
  return pushed.summary;
};

/** Each check of the stall workflow, by name: the lines that describe a stall. */
const STALLS: Readonly<Record<string, () => Promise<string[]>>> = {
  blocked: async () => blockedStall(await readBlocked()),
  nightly: async () => nightlyStall(await readNightlyStatus(), new Date()),
  repro: async () => reproStall(await readReproStatus()),
};

/** One check of the stall workflow; a stall fails it, and is written to the summary. */
const stall = async (args: readonly string[]): Promise<string> => {
  const options = optionsOf(args, ["check", "summary"]);
  const what = options.get("check") ?? "";
  const { [what]: check } = STALLS;
  if (!check) {
    throw new RefusalError(USAGE);
  }
  const found = await check();
  if (found.length > NONE) {
    await summarise(
      options.get("summary") ?? "",
      `## Stall: ${what}\n\n${found.map((line) => `- ${line}`).join("\n")}\n\n`,
    );
    throw new RefusalError(found.join("\n"));
  }
  return `no stall: ${what}`;
};

const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  compare,
  decide: async (args) => {
    const options = optionsOf(args, ["plan", "smoke", "sbom", "out"]);
    const outputs = await decideNightly({
      out: options.get("out") ?? "",
      plan: options.get("plan") ?? "",
      revision: actionsVariable("GITHUB_SHA"),
      sbom: options.get("sbom") ?? "",
      smoke: options.get("smoke") ?? "",
      source: repositoryUrl(),
    });
    return outputs;
  },
  "move-tags": async (args) => {
    const [dir = ""] = positionalsOf(args, ONE);
    const moved = await moveVariantTags(dir);
    return moved;
  },
  "nightly-status": nightlyStatus,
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
  records: pullRecords,
  stall,
  verdict,
  verify: async (args) => {
    const [digest = ""] = positionalsOf(args, ONE);
    await verifyAttestation(`${REPO}@${digest}`);
    return `verified ${REPO}@${digest}`;
  },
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
