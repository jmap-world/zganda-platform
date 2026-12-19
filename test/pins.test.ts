// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readPins, sourceOf } from "../src/pins";
import { afterAll, expect, test } from "bun:test";
import { changed, dirWith, expectRefusal, fixture, removeDirs, sumOf } from "./pins-support";
import { RefusalError } from "../src/lib";
import { variantById } from "../src/platform";

const VALID = await fixture("valid.toml");
const ENVIRONMENT = await fixture("environment.toml");
const SUM_OF_ALPHA = sumOf("1");
const ALPHA_SOURCE = `sha256 = "${SUM_OF_ALPHA}"\nurl = "https://example.org/alpha-{version}.tar.xz"\n`;
const SHORT_LENGTH = 63;
const LONG_LENGTH = 65;

afterAll(removeDirs);

/** Reads the pins of a directory holding the text as `case.toml`. */
const loadPins = async (text: string, forBuild = true): Promise<Component[]> => {
  const dir = await dirWith({ "case.toml": text });
  return readPins(dir, { forBuild });
};

const byName = (all: readonly Component[], name: string): Component => {
  const found = all.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no component \`${name}\``);
  }
  return found;
};

/** The table with only the components before the named one. */
const upTo = (text: string, name: string): string => {
  const [before = ""] = text.split(`[[component]]\nname = "${name}"`);
  return before;
};

test("readPins loads a valid table in file order", async () => {
  const all = await loadPins(VALID);
  expect(all.map((entry) => entry.name)).toEqual(["alpha", "beta", "gamma"]);
  expect(byName(all, "beta")).toMatchObject({
    patches: [],
    platforms: ["windows-x64", "windows-arm64"],
  });
  expect(byName(all, "gamma").assets).toEqual({
    "macos-arm64": {
      sha256: sumOf("5"),
      url: "https://example.org/gamma-{version}-macos-arm64.tar.zst",
    },
    "windows-x64": {
      sha256: sumOf("4"),
      url: "https://example.org/gamma-{version}-windows-x64.tar.zst",
    },
  });
});

test("readPins reads every key of a component", async () => {
  const alpha = byName(await loadPins(VALID), "alpha");
  expect(alpha).toEqual({
    build: "cmake",
    cpe: "cpe:2.3:a:example:alpha:1.2.3:*:*:*:*:*:*:*",
    layers: ["base"],
    license: "MIT",
    name: "alpha",
    omitted: ["the network back end"],
    options: ["-DCOMMON=ON"],
    optionsBy: {
      macos: ["-DOS=macos"],
      release: ["-DKIND=release"],
      windows: ["-DOS=windows"],
      "windows-x64": ["-DPLATFORM=windows-x64"],
    },
    patches: [{ file: "patches/alpha/fix.patch", sha256: sumOf("2") }],
    producer: "The Alpha Project",
    purl: "pkg:generic/alpha@1.2.3",
    sha256: SUM_OF_ALPHA,
    url: "https://example.org/alpha-{version}.tar.xz",
    version: "1.2.3",
  });
});

test("readPins reads every table file of a directory in name order, and not environment.toml", async () => {
  const renamed = changed(
    changed(VALID, 'name = "alpha"', 'name = "delta"'),
    'name = "beta"',
    'name = "epsilon"',
  );
  const dir = await dirWith({
    "a.toml": upTo(VALID, "beta"),
    "b.toml": upTo(renamed, "gamma"),
    "environment.toml": ENVIRONMENT,
  });
  const all = await readPins(dir, { forBuild: true });
  expect(all.map((entry) => entry.name)).toEqual(["alpha", "delta", "epsilon"]);
});

const REFUSALS: readonly (readonly [string, string, string, string])[] = [
  ["an unknown key", 'name = "alpha"', 'name = "alpha"\ncolour = "blue"', "colour"],
  ["an upper-case sha256", SUM_OF_ALPHA, sumOf("A"), "sha256"],
  ["a short sha256", SUM_OF_ALPHA, "1".repeat(SHORT_LENGTH), "sha256"],
  ["a malformed patch sha256", sumOf("2"), "2".repeat(LONG_LENGTH), "sha256"],
  ["a url without {version}", "alpha-{version}.tar.xz", "alpha.tar.xz", "{version}"],
  ["an unknown placeholder", "alpha-{version}.tar.xz", "alpha-{version}-{major}.tar.xz", "{major}"],
  ["an unknown layer", 'layer = "base"', 'layer = "gui"', "gui"],
  ["an unknown layer in a list", 'layer = "base"', 'layer = ["base", "gui"]', "gui"],
  ["an empty list of layers", 'layer = "base"', "layer = []", "layer"],
  ["a layer listed twice", 'layer = "base"', 'layer = ["base", "base"]', "base"],
  ["an unknown build system", 'build = "cmake"', 'build = "bazel"', "bazel"],
  ["an unknown platform in an options key", "options_macos", "options_freebsd", "freebsd"],
  ["a missing license", 'license = "MIT"\n', "", "license"],
  ["a missing producer", 'producer = "The Alpha Project"\n', "", "producer"],
  ["a missing purl", 'purl = "pkg:generic/alpha@{version}"\n', "", "purl"],
  ["no url and no assets", ALPHA_SOURCE, "", "url"],
];

for (const [what, from, to, fragment] of REFUSALS) {
  test(`readPins refuses ${what}, naming the file and the component`, async () => {
    const text = changed(VALID, from, to);
    await expectRefusal(loadPins(text), ["case.toml", "`alpha`", fragment]);
  });
}

test("readPins refuses an unknown platform in `platforms`", async () => {
  const text = changed(
    VALID,
    '["windows-x64", "windows-arm64"]',
    '["windows-x64", "windows-riscv64"]',
  );
  await expectRefusal(loadPins(text), ["case.toml", "`beta`", "windows-riscv64"]);
});

test("readPins refuses an unknown platform in `assets`", async () => {
  const text = VALID.replaceAll("assets.macos-arm64.", "assets.macos-x64.");
  await expectRefusal(loadPins(text), ["case.toml", "`gamma`", "macos-x64"]);
});

test("readPins refuses a component with both `url` and `assets`", async () => {
  const url = 'url = "https://example.org/gamma-{version}.tar.xz"';
  const text = changed(
    VALID,
    'version = "2.0.1"\n',
    `version = "2.0.1"\nsha256 = "${sumOf("6")}"\n${url}\n`,
  );
  await expectRefusal(loadPins(text), ["case.toml", "`gamma`", "url", "assets"]);
});

test("readPins refuses a name given twice, naming the file and the name", async () => {
  const text = changed(VALID, 'name = "beta"', 'name = "alpha"');
  await expectRefusal(loadPins(text), ["case.toml", "`alpha`", "twice"]);
});

test("readPins refuses a name given in two files, naming the second file", async () => {
  const dir = await dirWith({ "a.toml": upTo(VALID, "beta"), "b.toml": upTo(VALID, "beta") });
  await expectRefusal(readPins(dir, { forBuild: true }), ["b.toml", "`alpha`", "twice"]);
});

test("readPins refuses empty `assets`", async () => {
  const assets = VALID.slice(
    VALID.indexOf("assets.windows-x64.sha256"),
    VALID.indexOf('producer = "The Gamma'),
  );
  const text = changed(VALID, assets, "assets = {}\n");
  await expectRefusal(loadPins(text), ["case.toml", "`gamma`", "assets"]);
});

test("readPins refuses an empty sha256 for a build, and accepts it otherwise", async () => {
  const text = changed(VALID, SUM_OF_ALPHA, "");
  await expectRefusal(loadPins(text, true), ["case.toml", "`alpha`", "sha256", "pin-sums"]);
  const all = await loadPins(text, false);
  expect(byName(all, "alpha").sha256).toBe("");
});

test("readPins refuses an empty asset sha256 for a build, and accepts it otherwise", async () => {
  const text = changed(VALID, sumOf("4"), "");
  await expectRefusal(loadPins(text, true), ["case.toml", "`gamma`", "sha256"]);
  const all = await loadPins(text, false);
  expect(sourceOf(byName(all, "gamma"), "windows-x64").sha256).toBe("");
});

test("readPins refuses a key outside `[[component]]`", async () => {
  await expectRefusal(loadPins(`common = []\n${VALID}`), ["case.toml", "common"]);
});

test("optionsFor returns the common options, then the OS's, the kind's and the platform's", async () => {
  const alpha = byName(await loadPins(VALID), "alpha");
  expect(optionsFor(alpha, variantById("windows-x64-release-x86-64-v2"))).toEqual([
    "-DCOMMON=ON",
    "-DOS=windows",
    "-DKIND=release",
    "-DPLATFORM=windows-x64",
  ]);
  expect(optionsFor(alpha, variantById("macos-arm64-debug"))).toEqual([
    "-DCOMMON=ON",
    "-DOS=macos",
  ]);
});

test("componentsOf leaves out a component built on other platforms only", async () => {
  const all = await loadPins(VALID);
  const names = (platform: "macos-arm64" | "windows-x64"): string[] =>
    componentsOf("base", platform, all).map((entry) => entry.name);
  expect(names("macos-arm64")).toEqual(["alpha"]);
  expect(names("windows-x64")).toEqual(["alpha", "beta"]);
});

test("a component listed in two layers is a component of each", async () => {
  const all = await loadPins(changed(VALID, 'layer = "base"', 'layer = ["toolchain", "base"]'));
  expect(byName(all, "alpha").layers).toEqual(["toolchain", "base"]);
  const names = (layer: "base" | "toolchain"): string[] =>
    componentsOf(layer, "macos-arm64", all).map((entry) => entry.name);
  expect(names("base")).toEqual(["alpha"]);
  expect(names("toolchain")).toEqual(["alpha", "gamma"]);
});

test("sourceOf returns the platform's asset with the version substituted", async () => {
  const gamma = byName(await loadPins(VALID), "gamma");
  expect(sourceOf(gamma, "windows-x64")).toEqual({
    sha256: sumOf("4"),
    url: "https://example.org/gamma-2.0.1-windows-x64.tar.zst",
  });
});

test("sourceOf refuses a platform that has no asset", async () => {
  const gamma = byName(await loadPins(VALID), "gamma");
  const missing = (): unknown => sourceOf(gamma, "windows-arm64");
  expect(missing).toThrow(RefusalError);
  expect(missing).toThrow(/`gamma`.*`windows-arm64`/u);
});

test("sourceOf substitutes {minor} with the version's first two parts, whatever the key", async () => {
  const beta = byName(await loadPins(VALID), "beta");
  expect(sourceOf(beta, "windows-arm64")).toEqual({
    sha256: sumOf("3"),
    url: "https://example.org/6.140/6.140.0/beta-6.140.0.tar.xz",
  });
});

const BAD_NAMES = ["../evil", ".", "..", "a/b", String.raw`a\b`, "Alpha", "-alpha", "al pha"];

for (const bad of BAD_NAMES) {
  test(`readPins refuses the component name \`${bad}\`, naming the file and the name`, async () => {
    const text = changed(VALID, 'name = "alpha"', `name = ${JSON.stringify(bad)}`);
    await expectRefusal(loadPins(text), ["case.toml", `\`${bad}\``, "path segment"]);
  });
}

test("readPins refuses an empty component name, naming the file", async () => {
  const text = changed(VALID, 'name = "alpha"', 'name = ""');
  await expectRefusal(loadPins(text), ["case.toml", "name"]);
});
