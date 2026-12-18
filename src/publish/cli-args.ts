// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** What the release commands read from their command line and from the Actions runner. */

import { RefusalError } from "../lib";
import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import process from "node:process";

export const USAGE = [
  "usage: bun src/publish/cli.ts push-layer --dir <artifact> --layer <name> --key <key> --identity <id>",
  "       bun src/publish/cli.ts ensure-record --dir <artifact> --layer <name> --key <key> --digest <digest>",
  "       bun src/publish/cli.ts current --variant <id> --layers <smoke.json> --out <dir>",
  "       bun src/publish/cli.ts decide-variant --variant <id> --layers <smoke.json> --smoke <dir> --sbom <dir> --out <dir>",
  "       bun src/publish/cli.ts push-index --index <file> --sbom <dir>",
  "       bun src/publish/cli.ts verify <digest> [--tag <variant>]",
  "       bun src/publish/cli.ts variant-status --variant <id> --decision <file> --released <job result>",
  "       bun src/publish/cli.ts platform-status --platform <id>",
  "       bun src/publish/cli.ts compare --layer <name> --key <key> --identity <id> --artifacts <dir> --out <file>",
  "       bun src/publish/cli.ts holds --compared <dir> --summary <file>",
  "       bun src/publish/cli.ts stall --check variant|platform --summary <file>",
].join("\n");
const NONE = 0;

/** A variable the Actions runner sets, refused when absent. */
export const actionsVariable = (name: string): string => {
  const value = process.env[name] ?? "";
  if (value === "") {
    throw new RefusalError(`${name} is not set: run this in a GitHub Actions job`);
  }
  return value;
};

/** The URL of the repository the run belongs to. */
export const repositoryUrl = (): string =>
  `${actionsVariable("GITHUB_SERVER_URL")}/${actionsVariable("GITHUB_REPOSITORY")}`;

/** The URL of the workflow run this job belongs to. */
export const runUrl = (): string =>
  `${repositoryUrl()}/actions/runs/${actionsVariable("GITHUB_RUN_ID")}`;

/** Where a command writes its job summary: the file the runner names, appended to. */
export const summarise = async (path: string, text: string): Promise<void> => {
  await appendFile(path, text);
};

/** The options a command takes, every one required, by name. */
export const optionsOf = (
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
