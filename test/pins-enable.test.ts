// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, optionsFor, readPins } from "../src/pins";
import { afterAll, expect, test } from "bun:test";
import { changed, dirWith, expectRefusal, fixture, removeDirs } from "./pins-support";
import { variantById } from "../src/platform";

const VALID = await fixture("valid.toml");

afterAll(removeDirs);

/** The fixture with `alpha` built by an FFmpeg-style configure that names its components. */
const CONFIGURED = changed(
  changed(VALID, 'build = "cmake"', 'build = "configure"'),
  'omitted = ["the network back end"]',
  'omitted = ["the network back end"]\nenable.decoder = ["h264", "aac"]\nenable.demuxer = ["mov"]',
);

const alphaOf = async (text: string): Promise<Component> => {
  const dir = await dirWith({ "case.toml": text });
  const [alpha] = await readPins(dir, { forBuild: true });
  if (!alpha) {
    throw new Error("no component");
  }
  return alpha;
};

test("readPins reads the components a configure build enables, by kind", async () => {
  const alpha = await alphaOf(CONFIGURED);
  expect(alpha.enable).toEqual({ decoder: ["h264", "aac"], demuxer: ["mov"] });
});

test("optionsFor gives each kind's names as one option, after the common options", async () => {
  const alpha = await alphaOf(CONFIGURED);
  expect(optionsFor(alpha, variantById("macos-arm64-debug"))).toEqual([
    "-DCOMMON=ON",
    "--enable-decoder=h264,aac",
    "--enable-demuxer=mov",
    "-DOS=macos",
  ]);
});

test("readPins refuses an unknown kind of component", async () => {
  const text = changed(CONFIGURED, "enable.demuxer", "enable.muxer");
  await expectRefusal(alphaOf(text), ["case.toml", "`alpha`", "muxer"]);
});

test("readPins refuses a name given twice in one kind", async () => {
  const text = changed(CONFIGURED, '["mov"]', '["mov", "mov"]');
  await expectRefusal(alphaOf(text), ["case.toml", "`alpha`", "mov"]);
});

test("readPins refuses `enable` on a build that is not an FFmpeg-style configure", async () => {
  const text = changed(CONFIGURED, 'build = "configure"', 'build = "cmake"');
  await expectRefusal(alphaOf(text), ["case.toml", "`alpha`", "enable"]);
});
