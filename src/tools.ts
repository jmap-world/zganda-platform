// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type LayerName, layerNameOf } from "./layer-names";
import { type PlatformId, variantById } from "./platform";
import { RefusalError, eachInOrder, messageOf, run } from "./lib";
import {
  type ToolContext,
  type ToolInstall,
  checkOrder,
  installOf,
  isWindows,
  toolsFor,
} from "./tool-installs";
import type { Tool } from "./pins";
import { appendFile } from "node:fs/promises";
import { buildPathsOf } from "./build-paths";
import { fetchSource } from "./fetch";
import { hostStepEnv } from "./host-fence";
import { parseArgs } from "node:util";
import path from "node:path";
import process from "node:process";
import { readEnvironment } from "./environment";
import { which } from "bun";

/**
 * Installs the `[[tool]]` entries of pins/environment.toml that a layer's job needs on this
 * platform: the build tools mise does not provide everywhere. Each is installed under a tools
 * directory of its own, outside the build prefix, so that nothing of it enters a layer's
 * archive, and its programs are put on PATH for the job's later steps.
 */

const USAGE = "usage: bun src/tools.ts install --layer <layer> [--variant <id>] [--cache <dir>]";
const FIRST_ARGUMENT = 2;
const FAILURE = 1;

/** A directory as Windows writes it, on Windows. */
const native = (dir: string, platform: PlatformId): string => {
  if (isWindows(platform)) {
    return dir.replaceAll("/", "\\");
  }
  return dir;
};

/**
 * Hands what a tool gives to the job's later steps, through the files GitHub Actions names in
 * `GITHUB_PATH` and `GITHUB_ENV`; outside a job there are none, and nothing is written.
 */
const exportInstall = async (
  installed: Readonly<ToolInstall>,
  platform: PlatformId,
): Promise<void> => {
  const { GITHUB_ENV: envFile = "", GITHUB_PATH: pathFile = "" } = process.env;
  const paths = installed.path.map((dir) => `${native(dir, platform)}\n`).join("");
  const variables = Object.keys(installed.env)
    .map((name) => `${name}=${native(installed.env[name] ?? "", platform)}\n`)
    .join("");
  if (pathFile !== "" && paths !== "") {
    await appendFile(pathFile, paths);
  }
  if (envFile !== "" && variables !== "") {
    await appendFile(envFile, variables);
  }
};

interface InstallRequest {
  readonly tools: readonly Tool[];
  readonly platform: PlatformId;
  readonly root: string;
  readonly cache: string;
}

/** What `install` was asked: a layer, the variant it is built as, if any, and the cache. */
interface InstallArgs {
  readonly layer: LayerName;
  readonly variant?: string;
  readonly cache: string;
}

const argsOf = (args: readonly string[]): InstallArgs => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      cache: { type: "string" },
      layer: { type: "string" },
      variant: { type: "string" },
    },
  });
  if (typeof values.layer !== "string") {
    throw new RefusalError(USAGE);
  }
  const given = { cache: values.cache ?? "build/sources", layer: layerNameOf(values.layer) };
  if (typeof values.variant !== "string") {
    return given;
  }
  return Object.assign(given, { variant: values.variant });
};

/** What to install for a layer's job, on the variant's platform. */
const requestOf = async (given: InstallArgs, variant: string): Promise<InstallRequest> => {
  const { platform } = variantById(variant);
  const env = await readEnvironment();
  const tools = toolsFor(env.tools, given.layer, platform);
  checkOrder(tools);
  return { cache: given.cache, platform, root: buildPathsOf(platform).tools, tools };
};

/** MSVC's `link.exe` beside the `cl` vcvarsall put on PATH, on Windows. */
const linkerOf = (platform: PlatformId): Pick<ToolContext, "msvcLink"> => {
  const cl = which("cl");
  if (!isWindows(platform) || typeof cl !== "string") {
    return {};
  }
  return { msvcLink: path.join(path.dirname(cl), "link.exe").replaceAll("\\", "/") };
};

/** Downloads, installs and hands on each tool a layer's job needs, in table order. */
const install = async (args: readonly string[]): Promise<string> => {
  const given = argsOf(args);
  if (typeof given.variant !== "string") {
    return "a layer of every platform is built with no variant, and needs no tool";
  }
  const { cache, platform, root, tools } = await requestOf(given, given.variant);
  await eachInOrder(tools, async (tool) => {
    const archive = await fetchSource(tool, platform, cache);
    const context: ToolContext = Object.assign(linkerOf(platform), { archive, platform, root });
    const installed = installOf(tool, context);
    await eachInOrder(installed.steps, async (step) => {
      await run(step.cmd, { env: hostStepEnv(step.env ?? {}), showOutput: true });
    });
    await exportInstall(installed, platform);
  });
  return tools.map((tool) => `installed ${tool.name} ${tool.version}`).join("\n");
};

if (import.meta.main) {
  try {
    const [command = "", ...rest] = process.argv.slice(FIRST_ARGUMENT);
    if (command !== "install") {
      throw new RefusalError(USAGE);
    }
    process.stdout.write(`${await install(rest)}\n`);
  } catch (error) {
    process.stderr.write(`tools: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
