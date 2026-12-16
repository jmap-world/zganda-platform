// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, RECIPES, type Step, recipeOf } from "../src/recipes";
import { type LayerName, readPins } from "../src/pins";
import { afterAll, expect, test } from "bun:test";
import { eachInOrder, run } from "../src/lib";
import { expectRefusal, sumOf } from "./pins-support";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { BARE } from "./recipe-support";
import { file } from "bun";
import { installData } from "../src/data-install";
import { join } from "node:path/posix";
import { tmpdir } from "node:os";

const NONE = 0;
const made = await mkdtemp(join(tmpdir(), "data-test-"));

afterAll(async () => {
  await rm(made, { force: true, recursive: true });
});

interface Case {
  readonly layer: LayerName;
  readonly name: string;
  readonly options: readonly string[];
  /** The files of the source, by path. */
  readonly files: readonly string[];
  /** A prefix that an earlier component installed into. */
  readonly prefix?: string;
}

/** A source holding the case's files, and a context that installs it into a prefix. */
const contextOf = async (spec: Readonly<Case>): Promise<BuildContext> => {
  const dir = await mkdtemp(join(made, "case-"));
  const source = join(dir, "source");
  await Promise.all(
    spec.files.map(async (path) => {
      await mkdir(join(source, path, ".."), { recursive: true });
      await writeFile(join(source, path), path);
    }),
  );
  const { layer, name, options } = spec;
  return {
    build: join(dir, "build"),
    cache: BARE.cache,
    component: {
      build: "data",
      layers: [layer],
      license: "OFL-1.1",
      name,
      options,
      optionsBy: {},
      patches: [],
      producer: "A Font Project",
      purl: `pkg:generic/${name}@1`,
      sha256: sumOf("1"),
      url: "https://example.org/{version}.tar.gz",
      version: "1",
    } as const,
    epoch: BARE.epoch,
    jobs: BARE.jobs,
    layer,
    prefix: spec.prefix ?? join(dir, "prefix"),
    repoRoot: BARE.repoRoot,
    source,
  };
};

/** Runs the steps of the data recipe for a context, as a build does. */
const install = async (ctx: BuildContext): Promise<void> => {
  const { data } = RECIPES;
  if (!data) {
    throw new Error("no data recipe");
  }
  await mkdir(ctx.build, { recursive: true });
  await eachInOrder(data(ctx), async (step: Step) => {
    await run(step.cmd, { cwd: step.cwd, env: step.env });
  });
};

const manifestOf = async (prefix: string, name: string): Promise<unknown> => {
  const manifest: unknown = await file(join(prefix, "share/zganda-platform", name)).json();
  return manifest;
};

const namesIn = async (prefix: string, directory: string): Promise<string[]> => {
  const names = await readdir(join(prefix, directory));
  return names.toSorted();
};

test("a fonts component is installed flat under share/fonts/noto and listed with its component", async () => {
  const ctx = await contextOf({
    files: ["fonts/A/ttf/A-Regular.ttf", "fonts/B/ttf/B-Regular.ttf", "fonts/B/ttf/B-Bold.ttf"],
    layer: "fonts",
    name: "noto-test",
    options: ["fonts/*/ttf/*-Regular.ttf"],
  });
  await install(ctx);
  expect(await namesIn(ctx.prefix, "share/fonts/noto")).toEqual(["A-Regular.ttf", "B-Regular.ttf"]);
  expect(await manifestOf(ctx.prefix, "fonts.json")).toEqual({
    files: [
      { component: "noto-test", kind: "data", path: "share/fonts/noto/A-Regular.ttf" },
      { component: "noto-test", kind: "data", path: "share/fonts/noto/B-Regular.ttf" },
    ],
  });
});

test("a dictionaries component goes to share/hunspell, and a pattern with ! takes files out", async () => {
  const ctx = await contextOf({
    files: ["de/de_DE.aff", "de/de_DE.dic", "de/hyph_de_DE.dic"],
    layer: "dictionaries",
    name: "dicts-test",
    options: ["*/*.aff", "*/*.dic", "!**/hyph_*"],
  });
  await install(ctx);
  expect(await namesIn(ctx.prefix, "share/hunspell")).toEqual(["de_DE.aff", "de_DE.dic"]);
  expect(await manifestOf(ctx.prefix, "dictionaries.json")).toEqual({
    files: [
      { component: "dicts-test", kind: "data", path: "share/hunspell/de_DE.aff" },
      { component: "dicts-test", kind: "data", path: "share/hunspell/de_DE.dic" },
    ],
  });
});

test("a second component of a layer adds to the layer's manifest", async () => {
  const first = await contextOf({
    files: ["b.ttf"],
    layer: "fonts",
    name: "first",
    options: ["*.ttf"],
  });
  await install(first);
  const second = await contextOf({
    files: ["a.ttc"],
    layer: "fonts",
    name: "second",
    options: ["*.ttc"],
    prefix: first.prefix,
  });
  await install(second);
  expect(await manifestOf(first.prefix, "fonts.json")).toEqual({
    files: [
      { component: "second", kind: "data", path: "share/fonts/noto/a.ttc" },
      { component: "first", kind: "data", path: "share/fonts/noto/b.ttf" },
    ],
  });
});

test("licence files selected with tree: keep their paths, so equal names do not clash", async () => {
  const ctx = await contextOf({
    files: [
      "de/de_DE.aff",
      "de/de_DE.dic",
      "de/README.txt",
      "en/en_US.aff",
      "en/en_US.dic",
      "en/README.txt",
    ],
    layer: "dictionaries",
    name: "dicts-test",
    options: ["*/*.aff", "*/*.dic", "tree:*/README.txt"],
  });
  await install(ctx);
  expect(await namesIn(ctx.prefix, "share/zganda-platform/licenses/dicts-test/de")).toEqual([
    "README.txt",
  ]);
  expect(await namesIn(ctx.prefix, "share/zganda-platform/licenses/dicts-test/en")).toEqual([
    "README.txt",
  ]);
  expect(await namesIn(ctx.prefix, "share/hunspell")).toEqual([
    "de_DE.aff",
    "de_DE.dic",
    "en_US.aff",
    "en_US.dic",
  ]);
  expect(JSON.stringify(await manifestOf(ctx.prefix, "dictionaries.json"))).toContain(
    "share/zganda-platform/licenses/dicts-test/en/README.txt",
  );
});

test("a fallback file is installed only for a family without a primary file", async () => {
  const ctx = await contextOf({
    files: [
      "fonts/Has/slim/Has[wght].ttf",
      "fonts/Has/ttf/Has-Regular.ttf",
      "fonts/Only/ttf/Only-Regular.ttf",
      "fonts/Only/ttf/Only-Bold.ttf",
    ],
    layer: "fonts",
    name: "fallback-test",
    options: ["fonts/*/slim/*.ttf", "fallback:fonts/*/ttf/*-{Regular,Bold}.ttf"],
  });
  await install(ctx);
  expect(await namesIn(ctx.prefix, "share/fonts/noto")).toEqual([
    "Has[wght].ttf",
    "Only-Bold.ttf",
    "Only-Regular.ttf",
  ]);
});

test("the manifest tells licence files from data files", async () => {
  const ctx = await contextOf({
    files: ["a.ttf", "LICENSE"],
    layer: "fonts",
    name: "kinds",
    options: ["*.ttf", "tree:LICENSE"],
  });
  await install(ctx);
  expect(await manifestOf(ctx.prefix, "fonts.json")).toEqual({
    files: [
      { component: "kinds", kind: "data", path: "share/fonts/noto/a.ttf" },
      { component: "kinds", kind: "licence", path: "share/zganda-platform/licenses/kinds/LICENSE" },
    ],
  });
});

/** The install of a context's component, called directly so that a refusal can be read. */
const installOf = async (ctx: BuildContext): Promise<void> => {
  await installData({
    component: ctx.component.name,
    directory: "share/fonts/noto",
    licenses: "share/zganda-platform/licenses",
    manifest: "share/zganda-platform/fonts.json",
    patterns: ctx.component.options,
    prefix: ctx.prefix,
    source: ctx.source,
  });
};

test("a pattern that selects no file stops the build", async () => {
  const ctx = await contextOf({
    files: ["other/a.ttf"],
    layer: "fonts",
    name: "moved",
    options: ["fonts/*.ttf"],
  });
  await expectRefusal(installOf(ctx), ["matches `fonts/*.ttf`"]);
});

test("two files of one name are refused, not overwritten", async () => {
  const ctx = await contextOf({
    files: ["x/a.ttf", "y/a.ttf"],
    layer: "fonts",
    name: "twins",
    options: ["*/*.ttf"],
  });
  await expectRefusal(installOf(ctx), ["same name"]);
});

test("a component of a layer that holds no data is refused", async () => {
  const ctx = await contextOf({ files: ["a.ttf"], layer: "base", name: "stray", options: ["*"] });
  expect(() => recipeOf(ctx.component)(ctx)).toThrow("holds no data");
});

test("every pinned component of the fonts and dictionaries layers is fetched as data", async () => {
  const pins = await readPins(join(import.meta.dir, "..", "pins"), { forBuild: true });
  for (const layer of ["fonts", "dictionaries"] as const) {
    const components = pins.filter((pin) => pin.layers.includes(layer));
    expect(components.length).toBeGreaterThan(NONE);
    for (const component of components) {
      expect(component.build).toBe("data");
      expect(component.options.length).toBeGreaterThan(NONE);
    }
  }
});
