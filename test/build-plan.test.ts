// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Probed, identityOf } from "../src/identity";
import {
  WRONG_IDENTITY,
  layer,
  plannedIdentity,
  platform,
  rejection,
  removeRoot,
  requestIn,
  root,
  variant,
} from "./build-support";
import { afterAll, expect, test } from "bun:test";
import { buildLayer, probeHost, requestOf } from "../src/build";
import { BUILD_PATHS } from "../src/build-paths";
import { PLATFORMS } from "../src/platform";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import process from "node:process";
import { readEnvironment } from "../src/pins";
import { writeFile } from "node:fs/promises";

afterAll(removeRoot);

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
  const { msvcFullVersion, windowsSdkVersion } = msvc;
  return {
    apt: {},
    msvc: { [platform]: { msvcFullVersion, vcToolsVersion: PLANNED, windowsSdkVersion } },
  };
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
