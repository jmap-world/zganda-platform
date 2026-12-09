// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildRequest, type LayerRecord, buildLayer, probeHost } from "../src/build";
import { type IdentityInputs, type Probed, gatherInputs, identityOf } from "../src/identity";
import { RefusalError, run, sha256File } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { baselineOf, layerKey, layerNamed } from "../src/layers";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { readEnvironment, readPins } from "../src/pins";
import { hostPlatform } from "../src/platform";
import { hostToolchain } from "./host-toolchain";
import { join } from "node:path/posix";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { tmpdir } from "node:os";

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

// Two configure-and-build runs of CMake, on the slowest runner.
const BUILD_TIMEOUT = 600_000;
const REPO_ROOT = process.cwd().replaceAll("\\", "/");
const SHA256_LENGTH = 64;
const BELOW_IDENTITY = "a".repeat(SHA256_LENGTH);
const WRONG_IDENTITY = "b".repeat(SHA256_LENGTH);
const made = await mkdtemp(join(tmpdir(), "build-test-"));
const real = await realpath(made);
const root = real.replaceAll("\\", "/");
const platform = hostPlatform();
const variant = baselineOf(platform);
const layer = layerNamed("base");
const toolchainKey = layerKey(layerNamed("toolchain"), variant);
/**
 * The directory every build of the tests works in. Clang writes the absolute path of each source
 * file into ThinLTO bitcode whatever the prefix maps say, so two builds give the same archive only
 * from sources at the same path, as two runs of a layer job in the same checkout do.
 */
const WORK = join(root, "work");

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** The fixture project as a release tarball, with the pin that names it. */
const fixtureSource = async (): Promise<{ readonly url: string; readonly sha256: string }> => {
  const dist = join(root, "dist");
  await mkdir(dist, { recursive: true });
  const archive = join(dist, "hello-1.0.tar.gz");
  await run(["tar", "-czf", archive, "hello"], { cwd: join(REPO_ROOT, "test", "fixtures") });
  return {
    sha256: await sha256File(archive),
    url: `${pathToFileURL(dist).href}/hello-{version}.tar.gz`,
  };
};

const source = await fixtureSource();
const environment = await readFile(join(REPO_ROOT, "test/fixtures/layer/environment.toml"));

/** A pins directory of the fixture's environment and one component built with `build`. */
const pinsWith = async (name: string, build: string): Promise<string> => {
  const dir = join(root, name, "pins");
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
options = ["-DHELLO_FIXTURE=ON"]
`,
  );
  return dir;
};

/** A request to build the fixture layer in its own directories, on the toolchain's record. */
const requestIn = async (name: string, build = "cmake"): Promise<BuildRequest> => {
  const deps = join(root, name, "deps");
  await mkdir(deps, { recursive: true });
  const below = { identity: BELOW_IDENTITY, key: toolchainKey, layer: "toolchain" };
  await writeFile(join(deps, `toolchain-${toolchainKey}.record.json`), JSON.stringify(below));
  return {
    cache: join(root, name, "cache"),
    deps,
    layer,
    out: join(root, name, "out"),
    pinsDir: await pinsWith(name, build),
    repoRoot: REPO_ROOT,
    toolchain: await hostToolchain(),
    variant,
    work: WORK,
  };
};

const archiveOf = (request: Readonly<BuildRequest>, record: Readonly<LayerRecord>): string =>
  join(request.out, `${record.layer}-${record.key}.tar.gz`);

/** The identity of the fixture layer, as the plan computes it from this host's probe. */
const plannedIdentity = async (pinsDir: string): Promise<IdentityInputs> => {
  const [pins, env] = await Promise.all([
    readPins(pinsDir, { forBuild: true }),
    readEnvironment(pinsDir),
  ]);
  const probed = await probeHost(layer.name, env, variant);
  const below = { [`toolchain@${toolchainKey}`]: BELOW_IDENTITY };
  const inputs = await gatherInputs(
    layer,
    { below, env, pins, probed, repoRoot: REPO_ROOT },
    variant,
  );
  return inputs;
};

test(
  "a layer's record holds the identity the plan computes, and the sum of its archive",
  async () => {
    const request = await requestIn("first");
    const record = await buildLayer(request);
    const inputs = await plannedIdentity(request.pinsDir);
    expect(record.identity).toBe(identityOf(inputs));
    expect(record.environment).toEqual(inputs.environment);
    const written = await readFile(join(request.out, `base-${variant.id}.record.json`), "utf8");
    expect(JSON.parse(written)).toEqual(record);
    expect(await sha256File(archiveOf(request, record))).toBe(record.archiveSha256);
  },
  BUILD_TIMEOUT,
);

test(
  "a layer built twice from the same inputs gives the byte-identical archive",
  async () => {
    const firstRequest = await requestIn("once");
    const first = await buildLayer(firstRequest);
    const secondRequest = await requestIn("twice");
    const second = await buildLayer(secondRequest);
    const [one, two] = await Promise.all([
      readFile(archiveOf(firstRequest, first)),
      readFile(archiveOf(secondRequest, second)),
    ]);
    expect(second.archiveSha256).toBe(first.archiveSha256);
    expect(two.equals(one)).toBe(true);
  },
  BUILD_TIMEOUT,
);

test("a component whose build system has no recipe is refused, naming it", async () => {
  const request = await requestIn("no-recipe", "qt");
  const error = await rejection(buildLayer(request));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain("`qt`");
});

test("an identity other than the one computed is refused, naming both", async () => {
  const request = await requestIn("other-identity");
  const inputs = await plannedIdentity(request.pinsDir);
  const error = await rejection(buildLayer(Object.assign(request, { identity: WRONG_IDENTITY })));
  expect(error).toBeInstanceOf(RefusalError);
  expect(String(error)).toContain(WRONG_IDENTITY);
  expect(String(error)).toContain(identityOf(inputs));
});

const PLANNED = "0.0-planned";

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
  const { msvcFullVersion, windowsSdkVersion } = msvc;
  return {
    apt: {},
    msvc: { [platform]: { msvcFullVersion, vcToolsVersion: PLANNED, windowsSdkVersion } },
  };
};

test.skipIf(process.platform === "darwin")(
  "an identity planned on other apt packages or another MSVC names the versions that differ",
  async () => {
    const request = await requestIn("other-environment");
    const env = await readEnvironment(request.pinsDir);
    const probed = await probeHost(layer.name, env, variant);
    const planned = plannedProbe(probed);
    const error = await rejection(
      buildLayer(Object.assign(request, { identity: WRONG_IDENTITY, planned })),
    );
    expect(error).toBeInstanceOf(RefusalError);
    expect(String(error)).toContain(PLANNED);
  },
);
