// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins } from "../src/pins";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { dirname, join } from "node:path/posix";
import { expectRefusal, sumOf } from "./pins-support";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { ALPHA } from "./component-fixture";
import type { BuildContext } from "../src/recipes";
import type { LayerHook } from "../src/layers/index";
import { contextOf } from "./recipe-support";
import { file } from "bun";
import { icuHook } from "../src/layers/icu";
import { mediaHook } from "../src/layers/media";
import { tmpdir } from "node:os";

const macosVariant = (): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "macos");
  if (!found) {
    throw new Error("VARIANTS has no macOS variant");
  }
  return found;
};
const MACOS = macosVariant();
const FIXTURES = join(import.meta.dir, "fixtures/ffmpeg");
const PINNED = await readPins("pins", { forBuild: true });
const LISTS: Readonly<Record<string, Component["enable"]>> = Object.fromEntries(
  PINNED.map((entry) => [entry.name, entry.enable ?? {}]),
);

let prefix = "";
let source = "";

beforeEach(async () => {
  prefix = await mkdtemp(join(tmpdir(), "zp-media-hook-"));
  source = await mkdtemp(join(tmpdir(), "zp-media-source-"));
});

afterEach(async () => {
  await Promise.all([
    rm(prefix, { force: true, recursive: true }),
    rm(source, { force: true, recursive: true }),
  ]);
});

/** A component of the given name and layer, built from the temporary source into the prefix. */
const contextFor = (name: string, layer: "icu" | "media"): BuildContext => {
  const component: Component = {
    build: "autotools",
    enable: LISTS[name] ?? {},
    layers: [layer],
    license: ALPHA.license,
    name,
    options: [],
    optionsBy: {},
    patches: [],
    producer: ALPHA.producer,
    purl: ALPHA.purl,
    sha256: sumOf("1"),
    url: "https://example.org/{version}.tar.xz",
    version: ALPHA.version,
  };
  return Object.assign(contextOf(MACOS, component), { prefix, source });
};

const exists = async (path: string): Promise<boolean> => {
  const found = await file(join(prefix, path)).exists();
  return found;
};

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(join(prefix, path));
    return found.isDirectory();
  } catch {
    return false;
  }
};

/** Which of the paths are left in the prefix, as files or directories. */
const leftOf = async (paths: readonly string[]): Promise<string[]> => {
  const left = await Promise.all(
    paths.map(async (path) => (await exists(path)) || (await isDirectory(path))),
  );
  return paths.filter((_path, index) => left[index] === true);
};

/** A pkg-config file naming the prefix, or an empty file. */
const installedText = (path: string): string => {
  if (path.endsWith(".pc")) {
    return `prefix=${prefix}\nLibs: -L${prefix}/lib -lavcodec\n`;
  }
  return "";
};

/** Runs a component through the hooks, with `install` as the files its install writes. */
const build = async (
  hook: LayerHook,
  ctx: BuildContext,
  install: readonly string[],
): Promise<void> => {
  if (!hook.beforeComponent || !hook.afterComponent) {
    throw new Error("the layer has no component hooks");
  }
  await hook.beforeComponent(ctx);
  await Promise.all(
    install.map(async (path) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await file(join(prefix, path)).write(installedText(path));
    }),
  );
  await hook.afterComponent(ctx);
};

const packed = async (hook: LayerHook): Promise<void> => {
  if (!hook.beforePack) {
    throw new Error("the layer has no pack hook");
  }
  await hook.beforePack({ prefix });
};

/** Writes FFmpeg's two configuration headers into the source tree, `edit` applied to config.h. */
const configured = async (edit: (text: string) => string = (text) => text): Promise<void> => {
  const [configH, componentsH] = await Promise.all([
    file(join(FIXTURES, "config.h")).text(),
    file(join(FIXTURES, "config_components.h")).text(),
  ]);
  await Promise.all([
    file(join(source, "config.h")).write(edit(configH)),
    file(join(source, "config_components.h")).write(componentsH),
  ]);
};

const ICU_INSTALLED = [
  "bin/uconv",
  "include/unicode/utypes.h",
  "lib/icu/79.1/Makefile.inc",
  "lib/libicudata.a",
  "lib/libicui18n.a",
  "lib/libicuio.a",
  "lib/libicutu.a",
  "lib/libicuuc.a",
  "lib/pkgconfig/icu-i18n.pc",
  "lib/pkgconfig/icu-io.pc",
  "lib/pkgconfig/icu-uc.pc",
  "sbin/genrb",
  "share/icu/79.1/install-sh",
  "share/man/man1/uconv.1",
];

test("ICU keeps its four libraries, headers and pkg-config files, and none of its tools", async () => {
  await build(icuHook(), contextFor("icu", "icu"), ICU_INSTALLED);
  const kept = [
    "include/unicode/utypes.h",
    "lib/libicudata.a",
    "lib/libicui18n.a",
    "lib/libicuio.a",
    "lib/libicuuc.a",
    "lib/pkgconfig/icu-uc.pc",
  ];
  const gone = ["bin", "sbin", "lib/icu", "lib/libicutu.a", "share"];
  expect(await leftOf([...kept, ...gone])).toEqual(kept);
});

test("ICU's pkg-config files find the prefix from where the layer is unpacked", async () => {
  const hook = icuHook();
  await build(hook, contextFor("icu", "icu"), ICU_INSTALLED);
  await packed(hook);
  const text = await file(join(prefix, "lib/pkgconfig/icu-uc.pc")).text();
  expect(text).not.toContain(prefix);
  expect(text).toContain(`\${pcfiledir}/../..`);
});

test("an ICU build that installs no pkg-config file stops the build", async () => {
  await expectRefusal(build(icuHook(), contextFor("icu", "icu"), ["lib/libicuuc.a"]), [
    "lib/pkgconfig/icu-uc.pc",
  ]);
});

const FFMPEG_INSTALLED = [
  "include/libavcodec/avcodec.h",
  "include/libavformat/avformat.h",
  "include/libavutil/avutil.h",
  "include/libswresample/swresample.h",
  "include/libswscale/swscale.h",
  "lib/libavcodec.a",
  "lib/libavformat.a",
  "lib/libavutil.a",
  "lib/libswresample.a",
  "lib/libswscale.a",
  "lib/pkgconfig/libavcodec.pc",
  "lib/pkgconfig/libavformat.pc",
  "lib/pkgconfig/libavutil.pc",
  "lib/pkgconfig/libswresample.pc",
  "lib/pkgconfig/libswscale.pc",
  "share/ffmpeg/examples/decode_video.c",
];

test("a decode-only FFmpeg keeps its five libraries and drops its examples", async () => {
  await configured();
  await build(mediaHook(), contextFor("ffmpeg", "media"), FFMPEG_INSTALLED);
  const kept = ["include/libavcodec/avcodec.h", "lib/libavcodec.a", "lib/pkgconfig/libavutil.pc"];
  expect(await leftOf([...kept, "share"])).toEqual(kept);
});

test("FFmpeg's archives as MSVC names them are kept too", async () => {
  await configured();
  const msvc = FFMPEG_INSTALLED.map((path) =>
    path.replace(/^lib\/lib(?<name>\w+)\.a$/u, "lib/$<name>.lib"),
  );
  await build(mediaHook(), contextFor("ffmpeg", "media"), msvc);
  expect(await leftOf(["lib/avcodec.lib", "lib/swscale.lib"])).toEqual([
    "lib/avcodec.lib",
    "lib/swscale.lib",
  ]);
});

test("an FFmpeg configured with GPL code stops the build, before anything is kept", async () => {
  await configured((text) => text.replace("--disable-gpl", "--enable-gpl"));
  await expectRefusal(build(mediaHook(), contextFor("ffmpeg", "media"), FFMPEG_INSTALLED), [
    "decode only",
    "--enable-gpl",
  ]);
});

test("an image codec keeps what it installs, except documentation", async () => {
  await build(mediaHook(), contextFor("libwebp", "media"), [
    "include/webp/decode.h",
    "lib/libwebp.a",
    "share/man/man1/cwebp.1",
    "share/doc/libwebp/README",
  ]);
  expect(await leftOf(["include/webp/decode.h", "lib/libwebp.a", "share"])).toEqual([
    "include/webp/decode.h",
    "lib/libwebp.a",
  ]);
});

test("FFmpeg's pkg-config files find the prefix from where the layer is unpacked", async () => {
  await configured();
  const hook = mediaHook();
  await build(hook, contextFor("ffmpeg", "media"), FFMPEG_INSTALLED);
  await packed(hook);
  const text = await file(join(prefix, "lib/pkgconfig/libavcodec.pc")).text();
  expect(text).toBe(`prefix=\${pcfiledir}/../..\nLibs: -L\${pcfiledir}/../../lib -lavcodec\n`);
});
