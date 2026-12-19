// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readEnvironment, readPins } from "../src/pins";
import { PLATFORMS, type PlatformId } from "../src/platform";
import { aptCommands, aptPackagesOf } from "../src/apt-install";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";

const PINS = join(import.meta.dir, "..", "pins");
const ENV = await readEnvironment(PINS);
const COMPONENTS = await readPins(PINS, { forBuild: false });
const LINUX = Object.values(PLATFORMS)
  .filter((platform) => platform.os === "linux")
  .map((platform) => platform.id);

test("a layer's job installs the packages whose jobs include it, and the probe every one", () => {
  const toolchain = aptPackagesOf(ENV, "toolchain");
  expect(toolchain).toContain("git");
  expect(toolchain).toContain("zstd");
  expect(aptPackagesOf(ENV, "base")).not.toContain("zstd");
  expect(aptPackagesOf(ENV)).toEqual(ENV.apt.map((entry) => entry.name));
});

const NO_ASSET = { sha256: "", url: "" };

/** Whether a component's source for a platform is a zstd archive, which `tar` unpacks with `zstd`. */
const zstdSourceOn = (entry: Component, platform: PlatformId): boolean => {
  const { assets = {}, platforms = LINUX, url } = entry;
  const asset = assets[platform] ?? assets.source ?? NO_ASSET;
  return platforms.includes(platform) && (url ?? asset.url).endsWith(".tar.zst");
};

test("a layer that unpacks a zstd source on Linux installs zstd", () => {
  const unpacking = COMPONENTS.filter((entry) =>
    LINUX.some((platform) => zstdSourceOn(entry, platform)),
  );
  expect(unpacking).not.toEqual([]);
  const without = unpacking.flatMap((entry) =>
    entry.layers
      .filter((layer) => !aptPackagesOf(ENV, layer).includes("zstd"))
      .map((layer) => `${entry.name} in ${layer}`),
  );
  expect(without).toEqual([]);
});

const SNAPSHOT = "20261216T050000Z";

test("the packages are installed after every package of the image is upgraded", () => {
  const verbs = aptCommands(["git", "zstd"], SNAPSHOT).map((cmd: readonly string[]) =>
    cmd.filter((word) => !word.startsWith("-") && !word.includes("=") && word !== SNAPSHOT),
  );
  expect(verbs).toEqual([
    ["apt-get", "update"],
    ["apt-get", "upgrade"],
    ["apt-get", "install", "git", "zstd"],
  ]);
});

test("every apt command takes its packages from the snapshot", () => {
  for (const cmd of aptCommands(["git"], SNAPSHOT)) {
    expect(cmd.join(" ")).toContain(`--snapshot ${SNAPSHOT}`);
  }
});

test("on arm64 too, whose archive apt does not know the snapshot of", () => {
  for (const cmd of aptCommands(["git"], SNAPSHOT)) {
    expect(cmd).toContain(
      "Acquire::Snapshots::URI::Host::ports.ubuntu.com=https://snapshot.ubuntu.com/ubuntu/@SNAPSHOTID@/",
    );
  }
});

test("an index that cannot be downloaded fails the update", () => {
  const [update] = aptCommands(["git"], SNAPSHOT);
  expect(update).toContain("--error-on=any");
});

test("a job with no package to install is refused", () => {
  expect(() => aptCommands([], SNAPSHOT)).toThrow(RefusalError);
});
