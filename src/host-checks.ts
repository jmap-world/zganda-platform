// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Environment, LayerName } from "./pins";
import { type HostView, checkTools } from "./tool-checks";
import { type Os, PLATFORMS, type PlatformId, type Variant } from "./platform";
import { RefusalError, run } from "./lib";
import { file, which } from "bun";
import { buildPathsOf } from "./build-paths";
import path from "node:path";
import process from "node:process";
import { toolsFor } from "./tool-installs";

/**
 * Checks that the machine a layer is built on is the one its identity describes, where the
 * identity names a version the build cannot install itself: the Xcode a macOS build compiles
 * with, and the build tools of `[[tool]]`.
 */

const NONE = 0;

/** Refuses an `xcodebuild -version` output whose first line is not the pinned Xcode. */
export const checkXcode = (reported: string, pinned: string): void => {
  const [first = ""] = reported.trim().split("\n");
  if (first.trim() !== `Xcode ${pinned}`) {
    throw new RefusalError(
      `the active Xcode is \`${first.trim()}\`, not Xcode ${pinned}: select it with xcode-select -s`,
    );
  }
};

const activeXcode = async (): Promise<string> => {
  const reported = await run(["xcodebuild", "-version"]).catch((error: unknown) => {
    throw new RefusalError(
      "xcodebuild cannot report the active Xcode: select one with xcode-select -s",
      {
        cause: error,
      },
    );
  });
  return reported;
};

/**
 * The SDK a macOS variant is built against: the one of the active Xcode, which `checkHost` has
 * found to be the pinned one. Other platforms have none.
 */
export const sdkOf = async (platform: PlatformId): Promise<Readonly<{ sdk?: string }>> => {
  if (PLATFORMS[platform].os !== "macos") {
    return {};
  }
  const printed = await run(["xcrun", "--sdk", "macosx", "--show-sdk-path"]);
  return { sdk: printed.trim() };
};

/** The name of the Python mise installs on each system that tells CMake its Python. */
const PYTHON_NAMES: Readonly<Partial<Record<Os, string>>> = { macos: "python3", windows: "python" };

/**
 * `pythonOf`, with the way it searches PATH. A macOS or Windows build tells CMake to run the
 * Python that PATH finds first, which under `mise exec` is the Python mise.toml pins, written with
 * forward slashes. Linux builds are given none: their container's Python is the pinned one.
 */
export const pythonWith =
  (find: (name: string) => string | null) =>
  (platform: PlatformId): Readonly<{ python?: string }> => {
    const { [PLATFORMS[platform].os]: name } = PYTHON_NAMES;
    if (typeof name !== "string") {
      return {};
    }
    const python = find(name);
    if (typeof python !== "string") {
      throw new RefusalError(`\`${name}\` is not on PATH: run the build under \`mise exec\``);
    }
    return { python: python.replaceAll("\\", "/") };
  };

/** The Python a layer's CMake builds run, by absolute path: on macOS and Windows. */
export const pythonOf = pythonWith((name) => which(name));

/** The Python a build was given, as an object to merge into a context: empty when none was. */
export const pythonIn = ({ python }: Readonly<{ python?: string }>): { python?: string } => {
  if (typeof python === "string") {
    return { python };
  }
  return {};
};

/** This machine's PATH, variables and files, as a tool check reads them. */
const thisHost = (): HostView => ({
  env: process.env,
  exists: async (name: string): Promise<boolean> => {
    const found = await file(name).exists();
    return found;
  },
  path: (process.env["PATH"] ?? "").split(path.delimiter).filter((dir) => dir !== ""),
});

/**
 * Refuses to build a layer on a machine other than the one its identity describes: on macOS,
 * another Xcode than `env.xcode`; anywhere, a `[[tool]]` of the layer that is missing from the
 * fixed tools directory or that another copy hides on PATH.
 */
export const checkHost = async (
  layer: LayerName,
  env: Environment,
  built?: Variant,
): Promise<void> => {
  if (!built) {
    const named = env.tools.filter((tool) => tool.jobs.includes(layer)).map((tool) => tool.name);
    if (named.length > NONE) {
      throw new RefusalError(
        `layer \`${layer}\` is built without a variant, but \`[[tool]]\` ${named.join(", ")} install for it: there is no platform to check them for`,
      );
    }
    return;
  }
  const { platform } = built;
  if (PLATFORMS[platform].os === "macos") {
    checkXcode(await activeXcode(), env.xcode);
  }
  const tools = toolsFor(env.tools, layer, platform);
  await checkTools(tools, { platform, root: buildPathsOf(platform).tools }, thisHost());
};
