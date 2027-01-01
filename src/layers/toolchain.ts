// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Compiled, compiledOf } from "../recipes/common";
import { PLATFORMS, type PlatformId } from "../platform";
import { RefusalError, jsonText } from "../lib";
import { msvcRecord, readMsvc } from "../recipes/msvc";
import type { LayerHook } from "./index";
import { TOOLCHAIN_DIR } from "../toolchain";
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

/**
 * The content of `toolchain/toolchain.json`: the LLVM version and what `system` records of the
 * system the layer was built on. One toolchain layer serves every variant of a platform, so the
 * record holds only what is true of them all; the base layer records each variant's flags.
 */
export const toolchainRecord = (
  llvm: string,
  system: Readonly<Record<string, unknown>>,
): Record<string, unknown> => Object.fromEntries([["llvm", llvm], ...Object.entries(system)]);

/** Writes `toolchain/toolchain.json`. */
const writeRecord = async (ctx: BuildContext, { variant }: Compiled): Promise<void> => {
  const record = toolchainRecord(
    ctx.component.version,
    await systemRecord(ctx.repoRoot, variant.platform),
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
