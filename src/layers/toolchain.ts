// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Compiled, compiledOf } from "../recipes/common";
import { PLATFORMS, type PlatformId, type Variant } from "../platform";
import { RefusalError, jsonText } from "../lib";
import { TOOLCHAIN_DIR, toolchainOf } from "../toolchain";
import { msvcRecord, readMsvc } from "../recipes/msvc";
import type { LayerHook } from "./index";
import { flagsFor } from "../flags";
import { installRelease } from "../recipes/llvm-release";
import { join } from "node:path/posix";
import { readEnvironment } from "../pins";
import { verifyBundles } from "../llvm-signatures";
import { write } from "bun";

/**
 * The toolchain layer's work around the `llvm-release` recipe. Before the release's files are
 * read, their sha256 and Sigstore bundles are checked. Before the recipe, the release's programs
 * and, on macOS, clang's resource directory are copied into the layer. After it,
 * `toolchain/toolchain.json` is written.
 */

/** Placeholders in the recorded flags, for the paths each consumer chooses. */
export const PLACEHOLDERS = {
  build: "{build}",
  prefix: "{prefix}",
  sdk: "{sdk}",
} as const;

/** Copies the release's files into the layer. */
const beforeLlvm = async (ctx: BuildContext): Promise<void> => {
  const { variant } = compiledOf(ctx, "llvm-release");
  await installRelease(ctx.source, join(ctx.prefix, TOOLCHAIN_DIR), variant.platform);
};

/** What `toolchain.json` records of the system the layer was built on. */
export const systemRecord = async (
  repoRoot: string,
  platform: PlatformId,
): Promise<Readonly<Record<string, unknown>>> => {
  const { os } = PLATFORMS[platform];
  if (os === "windows") {
    return msvcRecord(await readMsvc(), platform);
  }
  const env = await readEnvironment(join(repoRoot, "pins"));
  return { xcode: env.xcode };
};

/** What the record of a toolchain layer is made from. */
export interface RecordInputs {
  readonly llvm: string;
  readonly variant: Variant;
  readonly epoch: number;
}

/**
 * The content of `toolchain/toolchain.json`: the LLVM version, the flags of the variant the layer
 * was built as, with `{prefix}` for the directory the layers are unpacked into, `{build}` for the
 * directory sources are built in and `{sdk}` for the macOS SDK, and what `system` records of the
 * system it was built on.
 */
export const toolchainRecord = (
  inputs: RecordInputs,
  system: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const { epoch, llvm, variant } = inputs;
  const flags = flagsFor(variant, toolchainOf(PLACEHOLDERS.prefix, variant.platform), {
    buildRoot: PLACEHOLDERS.build,
    epoch,
    prefix: PLACEHOLDERS.prefix,
    sdk: PLACEHOLDERS.sdk,
  });
  const shared = {
    flags: {
      cflags: flags.cflags,
      cxxflags: flags.cxxflags,
      ldflags: flags.ldflags,
      rustflags: flags.rustflags,
    },
    llvm,
    placeholders: {
      [PLACEHOLDERS.build]: "the directory sources are built in, which becomes `.`",
      [PLACEHOLDERS.prefix]: "the directory the layers are unpacked into",
      [PLACEHOLDERS.sdk]: "on macOS, the SDK `xcrun --sdk macosx --show-sdk-path` prints",
    },
    variant: variant.id,
  };
  return Object.fromEntries([...Object.entries(shared), ...Object.entries(system)]);
};

/** Writes `toolchain/toolchain.json`. */
const writeRecord = async (ctx: BuildContext, compiled: Compiled): Promise<void> => {
  const { variant } = compiled;
  const system = await systemRecord(ctx.repoRoot, variant.platform);
  const record = toolchainRecord(
    { epoch: ctx.epoch, llvm: ctx.component.version, variant },
    system,
  );
  await write(join(ctx.prefix, TOOLCHAIN_DIR, "toolchain.json"), jsonText(record));
};

/** Writes the record. */
const afterLlvm = async (ctx: BuildContext): Promise<void> => {
  await writeRecord(ctx, compiledOf(ctx, "llvm-release"));
};

/** The hooks of the toolchain layer, which act on its `llvm-release` component alone. */
export const TOOLCHAIN_HOOK: LayerHook = {
  afterComponent: async (ctx) => {
    if (ctx.component.build === "llvm-release") {
      await afterLlvm(ctx);
    }
  },
  beforeComponent: async (ctx) => {
    if (ctx.component.build === "llvm-release") {
      await beforeLlvm(ctx);
    }
  },
  beforePrepare: async (component, { cache, variant }) => {
    if (component.build !== "llvm-release") {
      return;
    }
    if (!variant) {
      throw new RefusalError(
        "LLVM's release is built for one platform: pass the toolchain layer a variant",
      );
    }
    await verifyBundles(component, variant.platform, cache);
  },
};
