// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildRequest, type LayerRecord, probeHost } from "../src/build";
import { type IdentityInputs, gatherInputs } from "../src/identity";
import { baselineOf, layerKey, layerNamed } from "../src/layers";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { readEnvironment, readPins } from "../src/pins";
import { run, sha256File } from "../src/lib";
import type { Variant } from "../src/platform";
import { buildPlatform } from "./build-host";
import { file } from "bun";
import { hostToolchain } from "./host-toolchain";
import { join } from "node:path/posix";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { tmpdir } from "node:os";

/** What a promise rejects with; fails the test when it resolves. */
export const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

// Two configure-and-build runs of CMake, on the slowest runner.
export const BUILD_TIMEOUT = 600_000;
export const REPO_ROOT = process.cwd().replaceAll("\\", "/");
export const SHA256_LENGTH = 64;
export const BELOW_IDENTITY = "a".repeat(SHA256_LENGTH);
export const WRONG_IDENTITY = "b".repeat(SHA256_LENGTH);
const made = await mkdtemp(join(tmpdir(), "build-test-"));
const real = await realpath(made);
export const root = real.replaceAll("\\", "/");
export const platform = buildPlatform();
export const variant = baselineOf(platform);
export const layer = layerNamed("base");
/**
 * The work directory of every build of the tests, which stands in for the fixed one of
 * `BUILD_PATHS`: a build writes it into what it produces.
 */
export const WORK = join(root, "work");

/** Removes every directory the build tests made. */
export const removeRoot = async (): Promise<void> => {
  await rm(root, { force: true, recursive: true });
};

/** The fixture project as a release tarball, with the pin that names it. */
const fixtureSource = async (): Promise<{
  readonly url: string;
  readonly sha256: string;
  readonly archive: string;
  readonly bytes: Uint8Array;
}> => {
  const dist = join(root, "dist");
  await mkdir(dist, { recursive: true });
  const archive = join(dist, "hello-1.0.tar.gz");
  await run(["tar", "-czf", archive, "hello"], { cwd: join(REPO_ROOT, "test", "fixtures") });
  return {
    archive,
    bytes: await file(archive).bytes(),
    sha256: await sha256File(archive),
    url: `${pathToFileURL(dist).href}/hello-{version}.tar.gz`,
  };
};

const source = await fixtureSource();

/**
 * Writes the fixture's tarball again, byte for byte, when it is gone: every test file that builds
 * shares the root, and the first to finish removes it.
 */
const keepSource = async (): Promise<void> => {
  if (!(await file(source.archive).exists())) {
    await mkdir(join(root, "dist"), { recursive: true });
    await file(source.archive).write(source.bytes);
  }
};
/**
 * The fixture's environment with the repository's own `[msvc]` pin: on Windows the build checks
 * that the `cl` of the job's environment is the pinned compiler.
 */
const environmentOf = async (): Promise<string> => {
  const [fixture, { msvc }] = await Promise.all([
    readFile(join(REPO_ROOT, "test/fixtures/layer/environment.toml"), "utf8"),
    readEnvironment(join(REPO_ROOT, "pins")),
  ]);
  return `${fixture}
[msvc]
version = "${msvc.version}"
compiler = "${msvc.compiler}"
url = "${msvc.url}"
sha256 = "${msvc.sha256}"
`;
};
const environment = await environmentOf();

/**
 * A pins directory of the fixture's environment and one component built with `build`, with the
 * options given after the fixture's own.
 */
const pinsWith = async (
  name: string,
  build: string,
  options: readonly string[],
): Promise<string> => {
  const dir = join(root, name, "pins");
  await keepSource();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "environment.toml"), environment);
  await writeFile(
    join(dir, "hello.toml"),
    `[[component]]
name = "hello"
layer = "base"
version = "1.0"
url = "${source.url}"
sha256 = "${source.sha256}"
producer = "zganda-platform"
license = "GPL-3.0-only"
purl = "pkg:generic/hello@{version}"
build = "${build}"
options = ${JSON.stringify(["-DHELLO_FIXTURE=ON", ...options])}
`,
  );
  return dir;
};

/** How one test's build differs from the others'. */
export interface Case {
  /** The build system of the component. */
  readonly build?: string;
  /** The prefix, emptied first; by default one of the test's own. */
  readonly deps?: string;
  readonly built?: Variant;
  /** Options of the component beyond the fixture's own. */
  readonly options?: readonly string[];
}

/**
 * A request to build the fixture layer, with its own pins, download cache and output directory,
 * on the toolchain's record in an empty prefix.
 */
export const requestIn = async (name: string, chosen: Case = {}): Promise<BuildRequest> => {
  const {
    build = "cmake",
    built = variant,
    deps = join(root, name, "deps"),
    options = [],
  } = chosen;
  await rm(deps, { force: true, recursive: true });
  await mkdir(deps, { recursive: true });
  const key = layerKey(layerNamed("toolchain"), built);
  const below = { identity: BELOW_IDENTITY, key, layer: "toolchain" };
  await writeFile(join(deps, `toolchain-${key}.record.json`), JSON.stringify(below));
  return {
    cache: join(root, name, "cache"),
    deps,
    layer,
    out: join(root, name, "out"),
    pinsDir: await pinsWith(name, build, options),
    repoRoot: REPO_ROOT,
    toolchain: await hostToolchain(),
    variant: built,
    work: WORK,
  };
};

export const archiveOf = (request: Readonly<BuildRequest>, record: Readonly<LayerRecord>): string =>
  join(request.out, `${record.layer}-${record.key}.tar.gz`);

/** The identity of the fixture layer, as the plan computes it from this host's probe. */
export const plannedIdentity = async (pinsDir: string): Promise<IdentityInputs> => {
  const [pins, env] = await Promise.all([
    readPins(pinsDir, { forBuild: true }),
    readEnvironment(pinsDir),
  ]);
  const probed = await probeHost(env, variant);
  const below = { [`toolchain@${layerKey(layerNamed("toolchain"), variant)}`]: BELOW_IDENTITY };
  const inputs = await gatherInputs(
    layer,
    { below, env, pins, probed, repoRoot: REPO_ROOT },
    variant,
  );
  return inputs;
};
