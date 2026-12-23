// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  CONTROL_FLOW,
  C_LEVEL,
  LIBCXX_HARDENING,
  NO_KIND_FLAGS,
  RUST_LEVEL,
  UNIX_KIND,
  UNIX_LINK_KIND,
  UNIX_RUST_KIND,
  pathMaps,
} from "./clang-flags";
import { type Kind, PLATFORMS, type Platform, type Variant } from "./platform";
import {
  FULL_LINK,
  MSVC_ARCH_LINK,
  MSVC_KIND,
  MSVC_LEVEL,
  MSVC_LINK_KIND,
  MSVC_PROJECT_DEFINES,
  MSVC_RUST_LINK_KIND,
  UCRT_FROM_SYSTEM,
  WHOLE_PROGRAM,
} from "./msvc-flags";
import { RefusalError } from "./lib";

/** The programs of the toolchain layer that builds use, and the layer's own directory. */
export interface Toolchain {
  readonly root: string;
  readonly cc: string;
  readonly cxx: string;
  readonly ar: string;
  readonly ranlib: string;
  readonly nm: string;
  readonly readobj: string;
}

/**
 * What a variant is compiled and linked with. `cxxflags` holds every flag of `cflags` and the
 * flags only C++ needs. `ldflags` is for a link that the C or C++ compiler driver runs, and
 * `rustflags` for one that rustc runs.
 */
export interface Flags {
  env: Record<string, string>;
  cflags: string[];
  cxxflags: string[];
  ldflags: string[];
  rustflags: string[];
}

export interface FlagsContext {
  /** The directory the sources are built in, written as `.` in every output. */
  readonly buildRoot: string;
  /** The directory of the layers below, written as `PREFIX_NAME` on macOS. */
  readonly prefix: string;
  /** Seconds since 1970, the time tools write into their outputs instead of the clock's. */
  readonly epoch: number;
  /** The macOS SDK of the pinned Xcode, which a macOS variant compiles and links against. */
  readonly sdk?: string;
}

/** Who compiles with the flags: the layers' own builds, or a consumer outside the platform. */
type Audience = "layers" | "consumer";

interface Input {
  readonly variant: Variant;
  readonly platform: Platform;
  readonly tc: Toolchain;
  readonly ctx: FlagsContext;
  readonly audience: Audience;
}

const OLDEST_MACOS = "15.0";

/** What macOS adds to the flags its variants share with the clang flags. */
interface UnixSystem {
  readonly compile: readonly string[];
  /** The compile flags the system adds for each kind. */
  readonly compileKind: Readonly<Record<Kind, readonly string[]>>;
  /** The link flags the system adds for each kind. */
  readonly linkKind: Readonly<Record<Kind, readonly string[]>>;
  readonly cxx: readonly string[];
  readonly link: (tc: Toolchain) => readonly string[];
  readonly rustLink: (tc: Toolchain) => readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The ld64 linker loads the libLTO.dylib next to itself, Xcode's, which cannot read the newer
 * bitcode of the toolchain layer's LLVM. The layer's own libLTO can.
 */
const ltoLibrary = (tc: Toolchain): string => `-Wl,-lto_library,${tc.root}/lib/libLTO.dylib`;

const MACOS_DEPLOYMENT = `-mmacosx-version-min=${OLDEST_MACOS}`;

/**
 * Clang ignores `-fstack-clash-protection` on Mach-O, so macOS goes without it. The system's
 * libc++ is found without `-stdlib`. With `ZERO_AR_DATE`, Apple's ld64 and libtool write no
 * timestamps. For Darwin, clang already describes every type in debug information and takes
 * math functions as not setting `errno`.
 */
const MACOS: UnixSystem = {
  compile: [MACOS_DEPLOYMENT],
  compileKind: NO_KIND_FLAGS,
  cxx: [],
  env: { MACOSX_DEPLOYMENT_TARGET: OLDEST_MACOS, ZERO_AR_DATE: "1" },
  link: (tc) => [MACOS_DEPLOYMENT, ltoLibrary(tc)],
  linkKind: NO_KIND_FLAGS,
  rustLink: (tc) => [`-Clink-arg=${ltoLibrary(tc)}`],
};

const toolEnv = ({ tc, ctx }: Input): Record<string, string> => ({
  AR: tc.ar,
  CC: tc.cc,
  CXX: tc.cxx,
  NM: tc.nm,
  RANLIB: tc.ranlib,
  SOURCE_DATE_EPOCH: String(ctx.epoch),
});

const remapRust = ({ ctx }: Input): string => `--remap-path-prefix=${ctx.buildRoot}=.`;

/** What the SDK adds to a macOS variant's flags. */
interface SdkFlags {
  readonly options: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The toolchain's clang is LLVM's, which does not ask `xcrun` for the SDK as Xcode's clang does,
 * so a macOS variant names it: `-isysroot` on every compile and link line, and `SDKROOT` for a
 * build that runs the compiler without the flags, such as a configure script's test or Rust's
 * linker.
 */
const sdkFlags = ({ ctx, variant }: Input): SdkFlags => {
  const { sdk } = ctx;
  if (typeof sdk !== "string") {
    throw new RefusalError(`no flags for \`${variant.id}\` without the macOS SDK to build against`);
  }
  return { env: { SDKROOT: sdk }, options: ["-isysroot", sdk] };
};

const macosFlags = (input: Input): Flags => {
  const { variant, platform, tc, ctx } = input;
  const level = C_LEVEL[variant.level];
  if (typeof level !== "object") {
    throw new RefusalError(
      `no macOS flags for \`${variant.id}\`: macOS builds release and debug variants at apple-m1`,
    );
  }
  const system = MACOS;
  const sdk = sdkFlags(input);
  const cflags = [
    ...level,
    ...UNIX_KIND[variant.kind],
    "-fstack-protector-strong",
    CONTROL_FLOW[platform.arch],
    "-fPIE",
    ...pathMaps(ctx.prefix, ctx.buildRoot),
    ...system.compile,
    ...system.compileKind[variant.kind],
    ...sdk.options,
  ];
  return {
    cflags,
    cxxflags: [...cflags, LIBCXX_HARDENING[variant.kind], ...system.cxx],
    env: Object.assign(toolEnv(input), system.env, sdk.env),
    ldflags: [
      ...system.link(tc),
      ...sdk.options,
      ...UNIX_LINK_KIND[variant.kind],
      ...system.linkKind[variant.kind],
    ],
    rustflags: [
      ...RUST_LEVEL[variant.level],
      ...UNIX_RUST_KIND[variant.kind],
      ...system.rustLink(tc),
      ...system.linkKind[variant.kind].map((arg) => `-Clink-arg=${arg}`),
      remapRust(input),
    ],
  };
};

/** The flags that only the layers' own builds take. */
const LAYERS_ONLY: ReadonlySet<string> = new Set([FULL_LINK, WHOLE_PROGRAM]);

/** The flags of one kind for who compiles with them: a consumer gets none of `LAYERS_ONLY`. */
const forAudience = (flags: readonly string[], audience: Audience): readonly string[] =>
  flags.filter((flag) => audience === "layers" || !LAYERS_ONLY.has(flag));

const windowsFlags = (input: Input): Flags => {
  const { variant, platform, ctx, audience } = input;
  const arch = MSVC_LEVEL[variant.level];
  if (typeof arch !== "string") {
    throw new RefusalError(
      `no Windows flags for \`${variant.id}\`: Windows builds release and debug variants at ` +
        "x86-64-v2, x86-64-v3 or armv8.2-a",
    );
  }
  const cflags = [
    arch,
    ...forAudience(MSVC_KIND[variant.kind], audience),
    "/GS",
    "/guard:cf",
    "/Brepro",
    "/MT",
    // `cl` ignores `/pathmap:` without it, with warning D9007.
    "/experimental:deterministic",
    // Only the build tree, for the reason `pathMaps` gives.
    `/pathmap:${ctx.buildRoot}=.`,
    ...MSVC_PROJECT_DEFINES,
  ];
  const finalLink = [
    ...MSVC_ARCH_LINK[platform.arch],
    "/Brepro",
    "/PDBALTPATH:%_PDB%",
    ...UCRT_FROM_SYSTEM,
  ];
  return {
    cflags,
    // CMake's default C++ flags hold `/EHsc`, which a project's own flags replace.
    cxxflags: [...cflags, "/EHsc", "/D_MSVC_STL_HARDENING=1"],
    env: toolEnv(input),
    ldflags: [
      ...forAudience(MSVC_LINK_KIND[variant.kind], audience),
      "/DYNAMICBASE",
      "/HIGHENTROPYVA",
      "/guard:cf",
      ...finalLink,
    ],
    rustflags: [
      ...RUST_LEVEL[variant.level],
      "-Ctarget-feature=+crt-static",
      "-Ccontrol-flow-guard",
      ...[...MSVC_RUST_LINK_KIND[variant.kind], ...finalLink].map((arg) => `-Clink-arg=${arg}`),
      remapRust(input),
    ],
  };
};

const flagsForAudience =
  (audience: Audience) =>
  (variant: Variant, tc: Toolchain, ctx: FlagsContext): Flags => {
    const platform = PLATFORMS[variant.platform];
    const input = { audience, ctx, platform, tc, variant };
    if (platform.os === "windows") {
      return windowsFlags(input);
    }
    return macosFlags(input);
  };

/** The compiler and linker flags, and the environment, a variant is built with. */
export const flagsFor = flagsForAudience("layers");

/**
 * The flags a consumer compiles and links its own code with against a variant's layers. They are
 * the variant's own but for two on Windows: `WHOLE_PROGRAM`, which a consumer's C and C++ cannot
 * use, while the link still names `/LTCG` for the layers' objects; and `FULL_LINK`, which would
 * make each of a consumer's debug links a full one.
 */
export const consumerFlagsFor = flagsForAudience("consumer");
