// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  CRT_SOURCE_DIR,
  buildCrtObjects,
  crtFlags,
  replaceCrtObjects,
  unpackCrtSources,
} from "../../../src/crt";
import { PLATFORMS, hostPlatform, variantsOf } from "../../../src/platform";
import { fetchSource, unpackSource } from "../../../src/fetch";
import { readEnvironment, readPins } from "../../../src/pins";
import { RefusalError } from "../../../src/lib";
import { flagsFor } from "../../../src/flags";
import { join } from "node:path/posix";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { sdkOf } from "../../../src/host-checks";
import { toolchainIn } from "../../../src/toolchain";
import { write } from "bun";

/**
 * Writes the flags that `make.sh` and `make.ps1` build the fixtures with: those of the platform's
 * release variant at its first level, with the compilers of the pinned LLVM release on macOS and
 * Linux, which this script downloads and unpacks into `<work>/llvm`, and MSVC on Windows.
 * Usage: bun prepare.ts <work directory>. It writes `<work>/flags/{env,cflags,ldflags}.txt`,
 * one entry per line.
 */

const FIRST_ARGUMENT = 2;
const SOURCE_DIR = import.meta.dir.replaceAll("\\", "/");

const [given] = process.argv.slice(FIRST_ARGUMENT);
if (typeof given !== "string") {
  throw new RefusalError("usage: bun prepare.ts <work directory>");
}
const work = path.resolve(given).replaceAll("\\", "/");
const platform = hostPlatform();
const variant = variantsOf(platform).find((entry) => entry.kind === "release");
if (!variant) {
  throw new RefusalError(`${platform} has no release variant`);
}
const pinsDir = join(SOURCE_DIR, "../../../pins");
const [pins, env] = await Promise.all([
  readPins(pinsDir, { forBuild: true }),
  readEnvironment(pinsDir),
]);

/** The pinned LLVM release unpacked into the work directory; Windows uses the pinned MSVC. */
const llvm = pins.find((entry) => entry.name === "llvm");
if (!llvm) {
  throw new RefusalError("the pins hold no `llvm` component");
}

const toolchainRoot = async (): Promise<string> => {
  if (PLATFORMS[platform].os === "windows") {
    return "";
  }
  const archive = await fetchSource(llvm, platform, join(work, "sources"));
  const root = await unpackSource(archive, join(work, "llvm"));
  return root;
};

const toolchain = toolchainIn(await toolchainRoot(), platform);
// The fixtures are built against no layers; the toolchain's headers stand where the prefix's are.
const context = { buildRoot: SOURCE_DIR, epoch: env.sourceDateEpoch, prefix: toolchain.root };
const flags = flagsFor(variant, toolchain, Object.assign(context, await sdkOf(platform)));
const out = join(work, "flags");
await mkdir(out, { recursive: true });

/**
 * On Linux x64, the release archive's `clang_rt.crtbegin.o` and `clang_rt.crtend.o` lack IBT and
 * SHSTK, so they are built again with the variant's flags and put in their place, as the
 * toolchain layer does. Their sources hold only compiler headers, so building them outside the
 * container gives the same objects. Returns the record of what was done.
 */
const hardenCrt = async (): Promise<string[]> => {
  if (platform !== "linux-x64") {
    return [];
  }
  const source = await unpackCrtSources(llvm, join(work, "sources"), join(work, "crt-source"));
  const objects = await buildCrtObjects({
    cc: toolchain.cc,
    cflags: flags.cflags,
    out: join(work, "crt"),
    source,
  });
  const dir = await replaceCrtObjects(toolchain.cc, objects);
  return [
    `crt objects: clang_rt.crtbegin.o and clang_rt.crtend.o in ${dir} replaced, built from ${CRT_SOURCE_DIR} of the pinned llvm-project source with:`,
    `  ${toolchain.cc} ${crtFlags(flags.cflags).join(" ")} -c`,
  ];
};

const lines = (entries: readonly string[]): string => entries.map((entry) => `${entry}\n`).join("");
const envLines = Object.entries(flags.env).map((pair: readonly [string, string]) => pair.join("="));
const crtRecord = await hardenCrt();
await Promise.all([
  write(join(out, "env.txt"), lines(envLines)),
  write(join(out, "cflags.txt"), lines(flags.cflags)),
  write(join(out, "ldflags.txt"), lines(flags.ldflags)),
  write(join(out, "variant.txt"), lines([variant.id])),
  write(join(out, "crt.txt"), lines(crtRecord)),
]);
process.stdout.write(`flags of ${variant.id} written to ${out}\n`);
