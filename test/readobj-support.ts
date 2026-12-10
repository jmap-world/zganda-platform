// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Variant, hostPlatform, variantById } from "../src/platform";
import { join } from "node:path/posix";
import process from "node:process";
import { readobjName } from "../src/llvm-readobj";
import { statSync } from "node:fs";

const REPO_ROOT = process.cwd().replaceAll("\\", "/");

/**
 * The pinned release's `llvm-readobj`, which `bun src/llvm-readobj.ts install` puts in
 * build/llvm-readobj, and which every test of the binary checks reads the fixtures with.
 */
export const READOBJ = join(REPO_ROOT, "build/llvm-readobj", readobjName(hostPlatform()));
if (!statSync(READOBJ, { throwIfNoEntry: false })) {
  throw new Error(`${READOBJ} is missing: run \`bun src/llvm-readobj.ts install\` first`);
}

/** The fixtures of one format, each built for the release variant named here. */
export interface FixtureSet {
  readonly format: string;
  readonly variant: Variant;
  /** The name of a fixture file without its check: `.exe` on Windows. */
  readonly suffix: string;
  /** The checks, each with a fixture `no-<check>` built without the flag it looks for. */
  readonly checks: readonly string[];
}

const ELF = ["bind-now", "fortify", "nx-stack", "pie", "relro", "stack-protector"];
// The PE sets of the published fixtures may also hold no-gs.exe, which no check reads.
const PE = ["dynamic-base", "guard-cf", "high-entropy-va", "nx-compat"];

export const FIXTURE_SETS: readonly FixtureSet[] = [
  {
    checks: [...ELF, "cet"],
    format: "elf-x64",
    suffix: "",
    variant: variantById("linux-x64-release-x86-64-v2"),
  },
  {
    checks: ELF,
    format: "elf-arm64",
    suffix: "",
    variant: variantById("linux-arm64-release-armv8-a"),
  },
  {
    checks: ["pie", "stack-protector"],
    format: "macho-arm64",
    suffix: "",
    variant: variantById("macos-arm64-release-apple-m1"),
  },
  {
    checks: [...PE, "cet-compat"],
    format: "pe-x64",
    suffix: ".exe",
    variant: variantById("windows-x64-release-x86-64-v2"),
  },
  {
    checks: PE,
    format: "pe-arm64",
    suffix: ".exe",
    variant: variantById("windows-arm64-release-armv8.2-a"),
  },
];

/**
 * Where `just setup` unpacks the fixtures, which are a release asset of the repository named by
 * test/fixtures/bin/fixtures.toml, not files of the repository.
 */
const FIXTURES = join(REPO_ROOT, "build/fixtures/bin");
if (!statSync(FIXTURES, { throwIfNoEntry: false })) {
  throw new Error(`${FIXTURES} is missing: run \`just setup\` first`);
}

/** The path of one fixture: `hardened`, or `no-<check>`. */
export const fixtureOf = (set: FixtureSet, name: string): string =>
  join(FIXTURES, set.format, `${name}${set.suffix}`);

/** The fixtures of the format this machine builds. */
export const hostFixtureSet = (): FixtureSet => {
  const platform = hostPlatform();
  const found = FIXTURE_SETS.find((set) => set.variant.platform === platform);
  if (!found) {
    throw new Error(`no fixtures of ${platform}`);
  }
  return found;
};
