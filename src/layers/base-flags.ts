// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Toolchain, consumerFlagsFor } from "../flags";
import { basename, dirname, join } from "node:path/posix";
import type { BasePack } from "./base";
import type { FlagsView } from "../recipes";
import { TOOLCHAIN_DIR } from "../toolchain";
import { byCodeUnits } from "../tree";
import { file } from "bun";
import { jsonText } from "../lib";
import { mkdir } from "node:fs/promises";

/**
 * The flags file of the base layer: the flags for consumers that compile C of their own, with
 * the build machine's directories replaced by placeholders.
 */

/** Placeholders in the recorded flags, for the paths each consumer chooses. */
export const PLACEHOLDERS = {
  build: "{build}",
  prefix: "{prefix}",
  sdk: "{sdk}",
} as const;

/** Where the flags of the variant are written, for C compiled outside the platform. */
export const FLAGS_FILE = "share/zganda-platform/flags.json";

/** A value with the keys of every object in it sorted, so that equal values print equally. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => sortedKeys(item));
  }
  if (typeof value === "object" && value !== null) {
    const entries = new Map(Object.entries(value));
    return Object.fromEntries(
      [...entries.keys()].toSorted(byCodeUnits).map((key) => [key, sortedKeys(entries.get(key))]),
    );
  }
  return value;
};

/**
 * `Flags` as canonical JSON: keys sorted by UTF-16 code units at every level, two spaces of
 * indent, a final newline.
 */
export const flagsJson = (flags: FlagsView): string => jsonText(sortedKeys(flags));

/** Whether a path is a directory or inside it, compared by whole path components. */
const isWithin = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

/** A program of the toolchain as a consumer finds it: from `{prefix}`, or by name on PATH. */
const portablePath = (path: string, prefix: string): string => {
  if (isWithin(path, prefix)) {
    return `${PLACEHOLDERS.prefix}${path.slice(prefix.length)}`;
  }
  return basename(path);
};

/**
 * The toolchain as every consumer has it: its own programs under `{prefix}`, and on Windows
 * MSVC's by name, which each machine's vcvarsall puts on PATH from a directory of its own.
 */
export const portableToolchain = (toolchain: Toolchain, prefix: string): Toolchain => {
  const { ar, cc, cxx, nm, ranlib, readobj } = toolchain;
  let { root } = toolchain;
  if (!isWithin(root, prefix)) {
    root = join(prefix, TOOLCHAIN_DIR);
  }
  return {
    ar: portablePath(ar, prefix),
    cc: portablePath(cc, prefix),
    cxx: portablePath(cxx, prefix),
    nm: portablePath(nm, prefix),
    ranlib: portablePath(ranlib, prefix),
    readobj: portablePath(readobj, prefix),
    root: portablePath(root, prefix),
  };
};

/**
 * Writes the variant's flags with `{prefix}` for the directory the layers are unpacked into,
 * `{build}` for the directory sources are built in and `{sdk}` for the macOS SDK.
 */
export const writeFlags = async (ctx: BasePack): Promise<void> => {
  const { flags, prefix, toolchain, variant } = ctx;
  const portable = consumerFlagsFor(variant, portableToolchain(toolchain, prefix), {
    buildRoot: PLACEHOLDERS.build,
    epoch: Number(flags.env["SOURCE_DATE_EPOCH"]),
    prefix: PLACEHOLDERS.prefix,
    sdk: PLACEHOLDERS.sdk,
  });
  const path = join(prefix, FLAGS_FILE);
  await mkdir(dirname(path), { recursive: true });
  await file(path).write(flagsJson(portable));
};
