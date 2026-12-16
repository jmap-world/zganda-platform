// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Environment, readEnvironment, readPins } from "../src/pins";
import { afterAll, expect, test } from "bun:test";
import { changed, dirWith, expectRefusal, fixture, removeDirs, sumOf } from "./pins-support";
import { join } from "node:path/posix";

const ENVIRONMENT = await fixture("environment.toml");
const REPOSITORY_PINS = join(import.meta.dir, "..", "pins");
const DIGEST_LENGTH = 40;
const EPOCH = 1_767_225_600;
const LAST = -1;

afterAll(removeDirs);

/** Reads a directory holding the text as `environment.toml`. */
const loadEnvironment = async (text: string): Promise<Environment> => {
  const dir = await dirWith({ "environment.toml": text });
  return readEnvironment(dir);
};

test("readEnvironment returns the environment, its tools, its apt packages and its schemas", async () => {
  expect(await loadEnvironment(ENVIRONMENT)).toEqual({
    apt: [{ jobs: ["toolchain", "smoke"], name: "libc6-dev" }],
    linuxContainer:
      "ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391",
    msvc: {
      compiler: "19.52.37032",
      sha256: sumOf("5"),
      url: "https://example.org/vs_BuildTools.exe",
      version: "18.13.1",
    },
    schemas: [
      { name: "cyclonedx-1.7", sha256: sumOf("7"), url: "https://example.org/bom-1.7.schema.json" },
    ],
    sourceDateEpoch: EPOCH,
    tools: [
      {
        jobs: ["base", "kde"],
        name: "pkgconf",
        platforms: ["macos-arm64", "windows-x64"],
        sha256: sumOf("6"),
        url: "https://example.org/pkgconf-{version}.tar.xz",
        version: "3.0.11",
      },
    ],
    xcode: "26.6",
  });
});

const TOOL_JOBS = 'jobs = ["base", "kde"]';
const APT_JOBS = 'jobs = ["toolchain", "smoke"]';

const REFUSALS: readonly (readonly [string, string, string, readonly string[]])[] = [
  [
    "an unknown key in a [[tool]]",
    TOOL_JOBS,
    `${TOOL_JOBS}\nmirror = "x"`,
    ["`pkgconf`", "mirror"],
  ],
  ["an unknown key in an [[apt]]", APT_JOBS, `${APT_JOBS}\nhold = true`, ["`libc6-dev`", "hold"]],
  [
    "a version in an [[apt]]",
    APT_JOBS,
    `${APT_JOBS}\nversion = "2.39-0ubuntu8"`,
    ["`libc6-dev`", "version"],
  ],
  [
    "an unknown key in a [[schema]]",
    'name = "cyclonedx-1.7"',
    'name = "cyclonedx-1.7"\nformat = "json"',
    ["format"],
  ],
  ["an [[apt]] job of fonts", APT_JOBS, 'jobs = ["toolchain", "fonts"]', ["`libc6-dev`", "fonts"]],
  [
    "an [[apt]] job of dictionaries",
    APT_JOBS,
    'jobs = ["dictionaries"]',
    ["`libc6-dev`", "dictionaries"],
  ],
  ["an [[apt]] job of all", APT_JOBS, 'jobs = ["all"]', ["`libc6-dev`", "all"]],
  [
    "a [[tool]] job that is no layer",
    TOOL_JOBS,
    'jobs = ["base", "smoke"]',
    ["`pkgconf`", "smoke"],
  ],
  [
    "a malformed [[schema]] sha256",
    sumOf("7"),
    "7".repeat(DIGEST_LENGTH),
    ["`cyclonedx-1.7`", "sha256"],
  ],
  ["an empty [[tool]] sha256", sumOf("6"), "", ["`pkgconf`", "sha256"]],
  [
    "an unknown platform in a [[tool]]",
    '"windows-x64"]',
    '"windows-riscv64"]',
    ["`pkgconf`", "windows-riscv64"],
  ],
  ["an unknown top-level key", 'xcode = "26.6"', 'xcode = "26.6"\nwinsdk = "10.0"', ["winsdk"]],
  ["no [msvc] table", "[msvc]", "[msvc_tools]", ["msvc"]],
  [
    "an unknown key in [msvc]",
    'compiler = "19.52.37032"',
    'compiler = "19.52.37032"\ntoolset = "14.52"',
    ["[msvc]", "toolset"],
  ],
  [
    "an [msvc] compiler emptied by an update",
    'compiler = "19.52.37032"',
    'compiler = ""',
    ["[msvc]", "compiler"],
  ],
  [
    "an [msvc] compiler that is not three numbers",
    'compiler = "19.52.37032"',
    'compiler = "19.52"',
    ["[msvc]", "compiler"],
  ],
  ["an empty [msvc] sha256", sumOf("5"), "", ["[msvc]", "sha256"]],
  ["a container without a digest", "ubuntu:24.04@sha256:", "ubuntu:24.04@", ["linux_container"]],
];

for (const [what, from, to, fragments] of REFUSALS) {
  test(`readEnvironment refuses ${what}`, async () => {
    const text = changed(ENVIRONMENT, from, to);
    await expectRefusal(loadEnvironment(text), ["environment.toml", ...fragments]);
  });
}

const VALID = await fixture("valid.toml");
const BUILT_TOOL = '[[tool]]\nname = "alpha"\ncomponent = "alpha"\njobs = ["toolchain"]\n';

/** Reads a directory holding the environment with one more tool, and the valid pin table. */
const loadWithTool = async (tool: string): Promise<Environment> => {
  const dir = await dirWith({
    "case.toml": VALID,
    "environment.toml": changed(ENVIRONMENT, "[[apt]]", `${tool}\n[[apt]]`),
  });
  return readEnvironment(dir);
};

test("readEnvironment gives a [[tool]] built from a component that component's version and source", async () => {
  const { tools } = await loadWithTool(BUILT_TOOL);
  expect(tools.at(LAST)).toEqual({
    component: "alpha",
    jobs: ["toolchain"],
    name: "alpha",
    sha256: sumOf("1"),
    url: "https://example.org/alpha-{version}.tar.xz",
    version: "1.2.3",
  });
});

const BUILT_TOOL_REFUSALS: readonly (readonly [string, string, readonly string[]])[] = [
  ["an unknown component", 'component = "omega"', ["`alpha`", "`omega`"]],
  [
    "a version beside a component",
    'component = "alpha"\nversion = "1.2.3"',
    ["`alpha`", "version"],
  ],
  [
    "a url beside a component",
    'component = "alpha"\nurl = "https://example.org/a-{version}.tar.xz"',
    ["`alpha`", "url"],
  ],
  [
    "a sha256 beside a component",
    `component = "alpha"\nsha256 = "${sumOf("1")}"`,
    ["`alpha`", "sha256"],
  ],
];

for (const [what, to, fragments] of BUILT_TOOL_REFUSALS) {
  test(`readEnvironment refuses a [[tool]] with ${what}`, async () => {
    const tool = changed(BUILT_TOOL, 'component = "alpha"', to);
    await expectRefusal(loadWithTool(tool), ["environment.toml", ...fragments]);
  });
}

test("the repository's pin table loads for a build, every checksum filled", async () => {
  const all = await readPins(REPOSITORY_PINS, { forBuild: true });
  expect(all.map((entry) => entry.name)).toContain("llvm");
  const environment = await readEnvironment(REPOSITORY_PINS);
  expect(environment.apt.map((entry) => entry.name)).toContain("libc6-dev");
});
