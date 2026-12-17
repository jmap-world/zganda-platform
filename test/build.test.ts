// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BUILD_TIMEOUT,
  REPO_ROOT,
  WRONG_IDENTITY,
  archiveOf,
  layer,
  plannedIdentity,
  platform,
  rejection,
  removeRoot,
  requestIn,
  root,
  variant,
} from "./build-support";
import { type Component, readEnvironment, readPins } from "../src/pins";
import { type LayerBuild, buildComponent } from "../src/build-steps";
import { PLATFORMS, variantById } from "../src/platform";
import { type Probed, identityOf } from "../src/identity";
import { RefusalError, sha256File } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { buildLayer, comparable, probeHost, requestOf } from "../src/build";
import { fixtureOf, hostFixtureSet } from "./readobj-support";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { BUILD_PATHS } from "../src/build-paths";
import type { BuildContext } from "../src/recipes";
import type { BuildRequest } from "../src/build-layer";
import { file } from "bun";
import { join } from "node:path/posix";
import path from "node:path";
import process from "node:process";

afterAll(removeRoot);

test(
  "a layer's record holds the identity the plan computes, and the sum of its archive",
  async () => {
    const request = await requestIn("first");
    const record = await buildLayer(request);
    const inputs = await plannedIdentity(request.pinsDir);
    expect(record.identity).toBe(identityOf(inputs));
    expect(record.planned).toBe(false);
    expect(record.environment).toEqual(inputs.environment);
    const written = await readFile(join(request.out, `base-${variant.id}.record.json`), "utf8");
    expect(JSON.parse(written)).toEqual(record);
    expect(await sha256File(archiveOf(request, record))).toBe(record.archiveSha256);
  },
  BUILD_TIMEOUT,
);

/**
 * Two builds at the same prefix and work directory, as every layer job uses the fixed ones of
 * `BUILD_PATHS`, from different download caches into different output directories. Builds at
 * other paths are not compared: whether a compiler writes a path into its output is the
 * compiler's affair, and the command line cannot build anywhere but at the fixed paths.
 */
test(
  "a layer built twice from the same inputs gives the byte-identical archive",
  async () => {
    const prefix = join(root, "prefix");
    const firstRequest = await requestIn("once", { deps: prefix });
    const first = await buildLayer(firstRequest);
    const secondRequest = await requestIn("twice", { deps: prefix });
    const second = await buildLayer(secondRequest);
    const [one, two] = await Promise.all([
      readFile(archiveOf(firstRequest, first)),
      readFile(archiveOf(secondRequest, second)),
    ]);
    expect(secondRequest.cache).not.toBe(firstRequest.cache);
    expect(second.archiveSha256).toBe(first.archiveSha256);
    expect(two.equals(one)).toBe(true);
  },
  BUILD_TIMEOUT,
);

// On Windows, a run-time check that CMake added (`/RTC1`) fails beside the debug variant's `/O1`.
test(
  "the debug variant builds with the variant's flags alone",
  async () => {
    const debug = variantById(`${platform}-debug`);
    const request = await requestIn("debug", { built: debug });
    const record = await buildLayer(request);
    expect(record.key).toBe(debug.id);
    expect(record.layer).toBe(layer.name);
  },
  BUILD_TIMEOUT,
);

test("a component whose build system has no recipe is refused, naming it", async () => {
  const request = await requestIn("no-recipe", { build: "msvc" });
  const error = await rejection(buildLayer(request));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("`msvc`");
});

/** A component option that installs one of the binary fixtures of this machine's format. */
const installing = (name: string): string => {
  const set = hostFixtureSet();
  return `-DHELLO_PROGRAM=${fixtureOf(set, name)}`;
};

test(
  "a layer that adds a hardened program builds",
  async () => {
    const request = await requestIn("hardened", { options: [installing("hardened")] });
    const record = await buildLayer(request);
    expect(record.layer).toBe(layer.name);
  },
  BUILD_TIMEOUT,
);

test(
  "a layer that adds a program without a hardening property is refused, naming both",
  async () => {
    const set = hostFixtureSet();
    const [check = ""] = set.checks;
    const request = await requestIn("unhardened", { options: [installing(`no-${check}`)] });
    const error = await rejection(buildLayer(request));
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain(`bin/no-${check}${set.suffix} (${check})`);
  },
  BUILD_TIMEOUT,
);

const PLANNED = "0.0-planned";
const NO_PROBES: Probed = { apt: {}, msvc: {} };

/** This host's probe, as the plan would have read it. */
const hostProbe = async (pinsDir: string): Promise<Probed> => {
  const env = await readEnvironment(pinsDir);
  const probed = await probeHost(layer.name, env, variant);
  return probed;
};

/** The probe of this host, with one version changed to `PLANNED`, as a plan might have seen it. */
const plannedProbe = (probed: Probed): Probed => {
  const [apt] = Object.values(probed.apt);
  if (apt) {
    const [name = ""] = Object.keys(apt.packages);
    const packages = Object.fromEntries([...Object.entries(apt.packages), [name, PLANNED]]);
    return { apt: { [platform]: { closures: apt.closures, packages } }, msvc: {} };
  }
  const [msvc] = Object.values(probed.msvc);
  if (!msvc) {
    throw new Error(`the host probe of ${platform} reads neither apt nor MSVC`);
  }
  return { apt: {}, msvc: { [platform]: { windowsSdkVersion: PLANNED } } };
};

test("an identity other than the one computed is refused, naming both", async () => {
  const request = await requestIn("other-identity");
  const inputs = await plannedIdentity(request.pinsDir);
  const probed = await hostProbe(request.pinsDir);
  const plan = { identity: WRONG_IDENTITY, probed };
  const error = await rejection(buildLayer(Object.assign(request, { plan })));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(WRONG_IDENTITY);
  expect(String(error)).toContain(identityOf(inputs));
});

test.skipIf(process.platform === "darwin")(
  "an identity planned on other apt packages or another MSVC names the versions that differ",
  async () => {
    const request = await requestIn("other-environment");
    const probed = await hostProbe(request.pinsDir);
    const plan = { identity: WRONG_IDENTITY, probed: plannedProbe(probed) };
    const error = await rejection(buildLayer(Object.assign(request, { plan })));
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain(PLANNED);
  },
);

test.skipIf(process.platform === "darwin")(
  "a plan's probe without this platform's probe is refused, naming the platform",
  async () => {
    const request = await requestIn("no-probe");
    const plan = { identity: WRONG_IDENTITY, probed: NO_PROBES };
    const error = await rejection(buildLayer(Object.assign(request, { plan })));
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain(`no probe of ${platform}`);
  },
);

const OUT = ["--out", "out"];
const paths = BUILD_PATHS[PLATFORMS[platform].os];

test("the command line builds at the fixed prefix and work directory of the system", async () => {
  const request = await requestOf(["layer", "base", "--variant", variant.id, ...OUT]);
  expect(request.deps).toBe(paths.prefix);
  expect(request.work).toBe(paths.work);
  const named = ["--deps", paths.prefix, "--work", paths.work];
  const same = await requestOf(["layer", "base", "--variant", variant.id, ...OUT, ...named]);
  expect(same.deps).toBe(paths.prefix);
});

test("the request names the repository by an absolute path, whatever a tool's working directory", async () => {
  const request = await requestOf(["layer", "base", "--variant", variant.id, ...OUT]);
  expect(request.repoRoot).toBe(process.cwd().replaceAll("\\", "/"));
  expect(path.isAbsolute(request.repoRoot)).toBe(true);
});

test.each([
  ["--deps", paths.prefix],
  ["--work", paths.work],
])("the command line refuses %s elsewhere, naming the fixed path", async (option, fixedPath) => {
  const args = ["layer", "base", "--variant", variant.id, ...OUT, option, join(root, "x")];
  const error = await rejection(requestOf(args));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(fixedPath);
});

test.each([
  ["--identity", WRONG_IDENTITY],
  ["--probed", "probed.json"],
])("the command line refuses %s without the other half of the plan", async (option, value) => {
  const args = ["layer", "base", "--variant", variant.id, ...OUT, option, value];
  const error = await rejection(requestOf(args));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("together");
});

test("the command line reads the plan from --identity and --probed", async () => {
  const probedFile = join(root, "probed.json");
  await writeFile(probedFile, JSON.stringify(NO_PROBES));
  const args = ["layer", "base", "--variant", variant.id, ...OUT, "--identity", WRONG_IDENTITY];
  const request = await requestOf([...args, "--probed", probedFile]);
  expect(request.plan).toEqual({ identity: WRONG_IDENTITY, probed: NO_PROBES });
});

test("the drive letter of a fixed path has no case, and nothing else changes", () => {
  expect(comparable("C:/zp/work")).toBe(comparable("c:/zp/work"));
  expect(comparable("D:/zp/Work")).toBe("d:/zp/Work");
  expect(comparable("D:/zp/work")).not.toBe(comparable("d:/zp/Work"));
  expect(comparable("/zp/work")).toBe("/zp/work");
});

const STOP = "stop before the recipe runs";

/** The only component of the fixture's pins. */
const componentOf = async (pinsDir: string): Promise<Component> => {
  const found = await readPins(pinsDir, { forBuild: true });
  const [first] = found;
  if (!first) {
    throw new Error("the fixture has no component");
  }
  return first;
};

/** A layer build in `work` whose hook passes on what its component's build tree holds, then stops. */
const stoppingBuild = (
  request: Readonly<BuildRequest>,
  work: string,
  onSeen: (names: readonly string[]) => void,
): LayerBuild => ({
  cache: request.cache,
  epoch: 0,
  hook: {
    beforeComponent: async (ctx: BuildContext): Promise<void> => {
      onSeen(await readdir(ctx.build));
      throw new Error(STOP);
    },
  },
  jobs: 1,
  layer: request.layer.name,
  prefix: request.deps,
  repoRoot: REPO_ROOT,
  work,
});

/** A work directory that holds a file of an earlier build in the component's tree, and another. */
const plantedWork = async (component: Readonly<Component>): Promise<string> => {
  const work = join(root, "stale-work");
  const tree = join(work, component.name, "build");
  await mkdir(tree, { recursive: true });
  await writeFile(join(tree, "stale.txt"), "left by an earlier build");
  await writeFile(join(work, "other.txt"), "not the build's");
  return work;
};

test(
  "a component's build tree is emptied before it is built, and the rest of the work directory is not",
  async () => {
    const request = await requestIn("stale-tree");
    const component = await componentOf(request.pinsDir);
    const work = await plantedWork(component);
    let seen: readonly string[] = ["not seen"];
    const build = stoppingBuild(request, work, (names) => {
      seen = names;
    });
    const error = await rejection(buildComponent(build, component));
    expect(String(error)).toContain(STOP);
    expect(seen).toEqual([]);
    expect(await file(join(work, "other.txt")).exists()).toBe(true);
  },
  BUILD_TIMEOUT,
);
