// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Compiled, compiledOf } from "../recipes/common";
import {
  LINUX_TRIPLES,
  RUNTIME_ARCHIVES,
  installRelease,
  projectSourceOf,
  tripleOf,
} from "../recipes/llvm-release";
import { PLATFORMS, type PlatformId, type Variant } from "../platform";
import { RefusalError, jsonText, run } from "../lib";
import { TOOLCHAIN_DIR, toolchainOf } from "../toolchain";
import { buildCrtObjects, replaceCrtObjects } from "../crt";
import { dirname, join } from "node:path/posix";
import { fetchSource, unpackSource } from "../fetch";
import { msvcRecord, readMsvc } from "../recipes/msvc";
import type { LayerHook } from "./index";
import { checkMarks } from "../checks/llvm";
import { flagsFor } from "../flags";
import { readEnvironment } from "../pins";
import { verifyBundles } from "../llvm-signatures";
import { write } from "bun";

/**
 * The toolchain layer's work around the `llvm-release` recipe. Before the release's files are
 * read, their sha256 and Sigstore bundles are checked. Before the recipe, the release's programs
 * and clang's resource directory are copied into the layer, and on Linux the llvm-project source
 * is unpacked for the C++ runtime the recipe builds. After it, on Linux:
 * compiler-rt's C start and end objects are built again with the platform's flags, and every
 * object of the runtime archives, of the builtins and of the start objects is checked for the
 * control-flow marks, and the C++ runtime's archives for the stack protector. Last, on every
 * platform, `toolchain/toolchain.json` is written.
 */

/** The GNU property features every hardened object carries on each Linux architecture. */
const MARKS: Readonly<Record<"x64" | "arm64", readonly string[]>> = {
  arm64: ["BTI", "PAC"],
  x64: ["IBT", "SHSTK"],
};

/**
 * The marks checked on the start objects and the builtins. On arm64 they are compiled with
 * `-mbranch-protection=standard` like everything else, but no program carries BTI and PAC while
 * glibc's own start files lack them, so only x64's are checked.
 */
const OBJECT_MARKS: Readonly<Record<"x64" | "arm64", readonly string[]>> = {
  arm64: [],
  x64: MARKS.x64,
};

/** Placeholders in the recorded flags, for the paths each consumer chooses. */
export const PLACEHOLDERS = {
  build: "{build}",
  prefix: "{prefix}",
  sdk: "{sdk}",
} as const;

const isLinux = (platform: PlatformId): boolean => PLATFORMS[platform].os === "linux";

/** Copies the release's files into the layer, and unpacks the source on Linux. */
const beforeLlvm = async (ctx: BuildContext): Promise<void> => {
  const { variant } = compiledOf(ctx, "llvm-release");
  const { platform } = variant;
  await installRelease(ctx.source, join(ctx.prefix, TOOLCHAIN_DIR), platform);
  if (isLinux(platform)) {
    const archive = await fetchSource(ctx.component, "source", ctx.cache);
    const unpacked = await unpackSource(archive, dirname(projectSourceOf(ctx)));
    if (unpacked !== projectSourceOf(ctx)) {
      throw new Error(
        `the llvm-project source unpacked to ${unpacked}, not ${projectSourceOf(ctx)}`,
      );
    }
  }
};

/** The builtins archive clang links into every program, as clang itself names it. */
const builtinsOf = async (cc: string): Promise<string> => {
  const printed = await run([cc, "--rtlib=compiler-rt", "-print-libgcc-file-name"]);
  return printed.trim();
};

/**
 * Builds compiler-rt's start and end objects with the variant's flags into the resource
 * directory, then refuses the layer unless the runtime archives, the builtins and those objects
 * carry the platform's marks and the C++ runtime's archives call the stack protector. The
 * builtins are checked for the marks alone: most of them have no buffer for the stack protector
 * to guard.
 */
const hardenLinux = async (ctx: BuildContext, compiled: Compiled): Promise<void> => {
  const { flags, toolchain, variant } = compiled;
  const objects = await buildCrtObjects({
    cc: toolchain.cc,
    cflags: flags.cflags,
    out: join(dirname(ctx.build), "crt"),
    source: projectSourceOf(ctx),
  });
  const runtimeDir = await replaceCrtObjects(toolchain.cc, objects);
  const { arch } = PLATFORMS[variant.platform];
  const libDir = join(toolchain.root, "lib", tripleOf(variant.platform));
  const starts = ["clang_rt.crtbegin.o", "clang_rt.crtend.o"].map((name) => join(runtimeDir, name));
  await checkMarks(
    {
      archives: RUNTIME_ARCHIVES.map((name) => join(libDir, name)),
      objects: [...starts, await builtinsOf(toolchain.cc)],
    },
    { archives: MARKS[arch], objects: OBJECT_MARKS[arch] },
    toolchain,
  );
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
  if (os === "macos") {
    return { xcode: env.xcode };
  }
  return { container: env.linuxContainer, triple: LINUX_TRIPLES[platform] };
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

/** Hardens and checks the Linux start objects and runtime, then writes the record. */
const afterLlvm = async (ctx: BuildContext): Promise<void> => {
  const compiled = compiledOf(ctx, "llvm-release");
  if (isLinux(compiled.variant.platform)) {
    await hardenLinux(ctx, compiled);
  }
  await writeRecord(ctx, compiled);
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
