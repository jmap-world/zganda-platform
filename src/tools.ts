// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type PlatformId, hostPlatform, variantById } from "./platform";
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
import { hostStepEnv } from "./homebrew-fence";
import { layerNameOf } from "./layer-names";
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

/** The platform tools are installed for: the variant's, or this machine's. */
const platformFor = (variant: string | undefined): PlatformId => {
  if (typeof variant !== "string") {
    return hostPlatform();
  }
  return variantById(variant).platform;
};

interface InstallRequest {
  readonly tools: readonly Tool[];
  readonly platform: PlatformId;
  readonly root: string;
  readonly cache: string;
}

const requestOf = async (args: readonly string[]): Promise<InstallRequest> => {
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
  const platform = platformFor(values.variant);
  const env = await readEnvironment();
  const tools = toolsFor(env.tools, layerNameOf(values.layer), platform);
  checkOrder(tools);
  return {
    cache: values.cache ?? "build/sources",
    platform,
    root: buildPathsOf(platform).tools,
    tools,
  };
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
  const { cache, platform, root, tools } = await requestOf(args);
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
