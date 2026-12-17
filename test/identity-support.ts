// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { ALPHA, DELTA, EXCLUDED_MODULES, QT } from "./component-fixture";
import type { BuildTools, Component, Environment, LayerName, Tool } from "../src/pins";
import { DPKG, withVersion } from "./apt-fixture";
import {
  type IdentityInputs,
  type IdentitySources,
  type MsvcProbe,
  OS_ONLY,
  type Probed,
  allIdentities,
  belowKeys,
  gatherInputs,
  readAptProbe,
} from "../src/identity";
import { type PlatformId, variantById } from "../src/platform";
import { changed, sumOf } from "./pins-support";
import { dirname, join } from "node:path/posix";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { layerNamed } from "../src/layers";
import { run } from "../src/lib";
import { tmpdir } from "node:os";

/** Everything identities are computed from, as plain values a test can change one at a time. */
export interface World {
  readonly pins: readonly Component[];
  readonly env: Environment;
  readonly probed: Probed;
  /** Repository path → content. */
  readonly files: Readonly<Record<string, string>>;
  /** Repository path → content, of files git does not track. */
  readonly untracked: Readonly<Record<string, string>>;
  /** What the identities below are made from. */
  readonly belowSeed: string;
}

export const MISE = `[tools]
bun = "1.4.5"
"aqua:Kitware/CMake" = "4.5.1"
"aqua:ninja-build/ninja" = "1.13.2"
"aqua:astral-sh/uv" = "0.13.13"
python = "3.15.2"
"pipx:meson" = "1.12.1"
"aqua:rhysd/actionlint" = "1.7.12"
"pipx:reuse" = "6.3.0"
`;

/** A Bun lockfile: `packer` and its dependency `helper` are loaded at run time; `linter` is not. */
export const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "dependencies": { "packer": "1.0.0" },
      "devDependencies": { "linter": "2.0.0" },
    },
  },
  "packages": {
    "helper": ["helper@3.1.0", "", {}, "sha512-helper"],
    "linter": ["linter@2.0.0", "", {}, "sha512-linter"],
    "packer": ["packer@1.0.0", "", { "dependencies": { "helper": "^3.0.0" } }, "sha512-packer"],
  }
}
`;

const BASE_ENV: Environment = {
  apt: [
    { jobs: ["toolchain", "base", "smoke"], name: "libc6-dev" },
    { jobs: ["qt-base"], name: "libdbus-1-dev" },
  ],
  linuxContainer:
    "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391",
  msvc: {
    compiler: "19.52.37032",
    sha256: sumOf("5"),
    url: "https://example.org/vs_BuildTools.exe",
    version: "18.13.1",
  },
  schemas: [],
  sourceDateEpoch: 1_767_225_600,
  tools: [
    {
      jobs: ["base", "kde"],
      name: "pkgconf",
      platforms: ["macos-arm64", "windows-x64", "windows-arm64"],
      sha256: sumOf("6"),
      url: "https://example.org/pkgconf-{version}.tar.xz",
      version: "3.0.11",
    },
    {
      assets: {
        "linux-arm64": { sha256: sumOf("8"), url: "https://example.org/gen-{version}-a.zip" },
        "linux-x64": { sha256: sumOf("7"), url: "https://example.org/gen-{version}-x.zip" },
      },
      jobs: ["base"],
      name: "generator",
      version: "2.1",
    },
  ],
  xcode: "26.6",
};

const BASE_APT = readAptProbe(DPKG, BASE_ENV.apt);

export const BASE_WORLD: World = {
  belowSeed: "first",
  env: BASE_ENV,
  files: Object.assign(
    Object.fromEntries(EXCLUDED_MODULES.map((path) => [path, "export const machinery = 1;\n"])),
    Object.fromEntries(
      Object.values(OS_ONLY)
        .flat()
        .map((path) => [path, "export const system = 1;\n"]),
    ),
    {
      "bun.lock": LOCK,
      "mise.toml": MISE,
      "patches/alpha/fix.patch": "--- a/x\n+++ b/x\n",
      "src/flags.ts": "export const level = 1;\n",
      "src/plan.ts": "export const plan = 1;\n",
      "src/sbom/model.ts": "export const model = 1;\n",
    },
  ),

  pins: [ALPHA, DELTA, QT],
  probed: {
    apt: { "linux-arm64": BASE_APT, "linux-x64": BASE_APT },
    msvc: {
      "windows-arm64": { windowsSdkVersion: "10.0.26100.0" },
      "windows-x64": { windowsSdkVersion: "10.0.26100.0" },
    },
  },
  untracked: {},
};

const made: string[] = [];
const FIRST = 0;

/** Writes the files under `root`. */
const writeAll = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
  await Promise.all(
    Object.keys(files).map(async (path) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), files[path] ?? "");
    }),
  );
};

/**
 * A fresh git repository whose index holds the files, with the untracked files beside them,
 * removed by `removeRepos`.
 */
export const repoOf = async (
  files: Readonly<Record<string, string>>,
  untracked: Readonly<Record<string, string>> = {},
): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "identity-test-"));
  made.push(root);
  await writeAll(root, files);
  await run(["git", "init", "--quiet"], { cwd: root });
  await run(["git", "add", "--all"], { cwd: root });
  await writeAll(root, untracked);
  return root;
};

export const removeRepos = async (): Promise<void> => {
  const roots = made.splice(FIRST);
  await Promise.all(
    roots.map(async (root) => {
      await rm(root, { force: true, recursive: true });
    }),
  );
};

/** A copy of a value with some of its fields replaced. */
export const merged = <Value extends object>(
  base: Value,
  change: Readonly<Partial<Value>>,
): Value => Object.assign(globalThis.structuredClone(base), change);

/** The world with one file's content replaced. */
export const withFile = (world: World, path: string, content: string): World =>
  merged(world, {
    files: Object.assign(globalThis.structuredClone(world.files), { [path]: content }),
  });

/** The sources of a world's identities, in a fresh repository holding its files. */
export const sourcesOf = async (world: World): Promise<IdentitySources> => {
  const repoRoot = await repoOf(world.files, world.untracked);
  return { env: world.env, pins: world.pins, probed: world.probed, repoRoot };
};

/** The inputs of one layer for one variant, or for none, with made-up identities below. */
export const inputsIn = async (
  world: World,
  name: LayerName,
  variantId?: string,
): Promise<IdentityInputs> => {
  const layer = layerNamed(name);
  const sources = await sourcesOf(world);
  if (typeof variantId !== "string") {
    return gatherInputs(layer, Object.assign(sources, { below: {} }));
  }
  const variant = variantById(variantId);
  const below = Object.fromEntries(
    belowKeys(layer, variant).map((key) => [key, `${world.belowSeed} ${key}`]),
  );
  return gatherInputs(layer, Object.assign(sources, { below }), variant);
};

/** Every identity of the world, or those of the named platforms and the `all` layers. */
export const identitiesOf = async (
  world: World,
  platforms?: readonly PlatformId[],
): Promise<Map<string, string>> => {
  const sources = await sourcesOf(world);
  if (platforms) {
    return allIdentities(Object.assign(sources, { platforms }));
  }
  return allIdentities(sources);
};

/** The world with one component changed. */
export const withComponent = (
  world: World,
  name: string,
  change: Readonly<Partial<Component>>,
): World =>
  merged(world, {
    pins: world.pins.map((entry) => {
      if (entry.name !== name) {
        return entry;
      }
      return merged(entry, change);
    }),
  });

/** The world with the component `alpha` changed. */
export const withAlpha = (world: World, change: Readonly<Partial<Component>>): World =>
  withComponent(world, "alpha", change);

/** The world with one `[[tool]]` changed. */
export const withTool = (world: World, name: string, change: Readonly<Partial<Tool>>): World =>
  merged(world, {
    env: merged(world.env, {
      tools: world.env.tools.map((tool) => {
        if (tool.name !== name) {
          return tool;
        }
        return merged(tool, change);
      }),
    }),
  });

/** The world with the pinned Build Tools release changed. */
export const withBuildTools = (world: World, change: Readonly<Partial<BuildTools>>): World =>
  merged(world, { env: merged(world.env, { msvc: merged(world.env.msvc, change) }) });

/** The world with the MSVC probe of windows-x64 changed. */
export const withMsvc = (world: World, change: Readonly<Partial<MsvcProbe>>): World => {
  const { "windows-x64": probe } = world.probed.msvc;
  if (!probe) {
    throw new Error("the world has no MSVC probe of windows-x64");
  }
  const msvc = merged(world.probed.msvc, { "windows-x64": merged(probe, change) });
  return merged(world, { probed: merged(world.probed, { msvc }) });
};

/** The world whose apt probe of linux-x64 read one package at another version. */
export const withDpkg = (world: World, name: string, version: string): World => {
  const probe = readAptProbe(withVersion(DPKG, name, version), world.env.apt);
  const apt = merged(world.probed.apt, { "linux-x64": probe });
  return merged(world, { probed: merged(world.probed, { apt }) });
};

/** The world with mise.toml's version of one build tool changed. */
export const withBuildTool = (world: World, name: string): World => {
  const line = MISE.split("\n").find((entry) =>
    new RegExp(`^"?(?:[^"]*[:/])?${name}"? = `, "iu").test(entry),
  );
  if (typeof line !== "string") {
    throw new TypeError(`mise.toml has no line for ${name}`);
  }
  return withFile(world, "mise.toml", changed(MISE, line, line.replace(/"[^"]+"$/u, '"0.0.1"')));
};
