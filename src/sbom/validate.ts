// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The validators of both formats, each run as a process, and the schemas they read.
 *
 * Usage: bun src/sbom/validate.ts schemas [pins] [dir] | sums [pins]
 *
 * `schemas` fetches every `[[schema]]` of the pins' environment into `dir`, by default
 * `schemas/`, and checks its SHA-256. `sums` prints those SHA-256s joined by dashes, which CI
 * keys its cache of `schemas/` by, so that the gate does not depend on spdx.org being reachable.
 */

import { type Environment, readEnvironment } from "../pins";
import { RefusalError, messageOf, run } from "../lib";
import { URL, fileURLToPath } from "node:url";
import { fetchSource } from "../fetch";
import process from "node:process";
import { resolve } from "node:path/posix";

/** Where the schemas are fetched to, which git ignores. */
export const SCHEMA_DIR = "schemas";

/**
 * The directory of the `sitecustomize` module that makes spdx3-validate read its schemas from
 * the fetched copies.
 */
const OFFLINE = fileURLToPath(new URL("offline", import.meta.url));

/** The schemas spdx3-validate reads, by their address, are named in this variable. */
const SCHEMA_FILES_VARIABLE = "ZGANDA_SBOM_SCHEMA_FILES";

/** Fetches each schema into `dir` unless a copy with its SHA-256 is there; address → path. */
export const fetchSchemas = async (
  env: Readonly<Environment>,
  dir: string = SCHEMA_DIR,
): Promise<Record<string, string>> => {
  const fetched = await Promise.all(
    env.schemas.map(async (schema) => {
      const path = await fetchSource(
        { name: schema.name, sha256: schema.sha256, url: schema.url, version: "" },
        "source",
        dir,
      );
      return [schema.url, resolve(path)] as const;
    }),
  );
  return Object.fromEntries(fetched);
};

/**
 * Validates a CycloneDX 1.7 document with CycloneDX CLI, which holds the schemas itself. Each
 * validator's output is shown, since it names what is wrong.
 */
export const validateCycloneDx = async (path: string): Promise<void> => {
  await run(
    [
      "cyclonedx",
      "validate",
      "--input-file",
      path,
      "--input-format",
      "json",
      "--input-version",
      "v1_7",
      "--fail-on-errors",
    ],
    { showOutput: true },
  );
};

/**
 * Validates an SPDX 3.0.1 document with spdx3-validate, against its JSON schema and SPDX's SHACL
 * shapes. spdx3-validate downloads those, and the JSON-LD context, from spdx.org each time it
 * runs; here it reads the fetched copies, whose checksums are pinned, and may read nothing else.
 */
export const validateSpdx = async (
  path: string,
  schemas: Readonly<Record<string, string>>,
): Promise<void> => {
  await run(["spdx3-validate", "--quiet", "--json", path], {
    env: {
      // Python would otherwise write the module's bytecode beside it, into the worktree.
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONPATH: OFFLINE,
      [SCHEMA_FILES_VARIABLE]: JSON.stringify(schemas),
    },
    showOutput: true,
  });
};

const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const USAGE = "usage: bun src/sbom/validate.ts schemas [pins] [dir] | sums [pins]";

const main = async (args: readonly string[]): Promise<void> => {
  const [command, pins = "pins", dir = SCHEMA_DIR] = args;
  if (command === "sums") {
    const { schemas } = await readEnvironment(pins);
    process.stdout.write(`${schemas.map((schema) => schema.sha256).join("-")}\n`);
    return;
  }
  if (command !== "schemas") {
    throw new RefusalError(USAGE);
  }
  const fetched = await fetchSchemas(await readEnvironment(pins), dir);
  process.stdout.write(`${Object.values(fetched).join("\n")}\n`);
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(FIRST_ARGUMENT));
  } catch (error) {
    process.stderr.write(`sbom: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
