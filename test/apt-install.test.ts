// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { aptCommands, aptPackagesOf } from "../src/apt-install";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import { readEnvironment } from "../src/pins";

const ENV = await readEnvironment(join(import.meta.dir, "..", "pins"));

test("a layer's job installs the packages whose jobs include it, and the probe every one", () => {
  const toolchain = aptPackagesOf(ENV, "toolchain");
  expect(toolchain).toContain("git");
  expect(toolchain).toContain("zstd");
  expect(aptPackagesOf(ENV, "base")).not.toContain("zstd");
  expect(aptPackagesOf(ENV)).toEqual(ENV.apt.map((entry) => entry.name));
});

test("the packages are installed after every package of the image is upgraded", () => {
  expect(aptCommands(["git", "zstd"])).toEqual([
    ["apt-get", "update"],
    ["apt-get", "upgrade", "-y", "--no-install-recommends"],
    ["apt-get", "install", "-y", "--no-install-recommends", "git", "zstd"],
  ]);
});

test("a job with no package to install is refused", () => {
  expect(() => aptCommands([])).toThrow(RefusalError);
});
