// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  CONTROL_FLOW,
  C_LEVEL,
  LIBCXX_HARDENING,
  NO_KIND_FLAGS,
  UNIX_KIND,
  UNIX_LINK_KIND,
  UNIX_RUST_KIND,
} from "./clang-flags";
import { type Kind, type Level, PLATFORMS, type Platform, type Variant } from "./platform";
import {
  MSVC_ARCH_LINK,
  MSVC_KIND,
  MSVC_LEVEL,
  MSVC_LINK_KIND,
  MSVC_PROJECT_DEFINES,
  MSVC_RUST_LINK_KIND,
  UCRT_FROM_SYSTEM,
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
  /** Seconds since 1970, the time tools write into their outputs instead of the clock's. */
  readonly epoch: number;
  /** The macOS SDK of the pinned Xcode, which a macOS variant compiles and links against. */
  readonly sdk?: string;
}

interface Input {
  readonly variant: Variant;
  readonly platform: Platform;
  readonly tc: Toolchain;
  readonly ctx: FlagsContext;
}

const OLDEST_MACOS = "15.0";

/**
 * Rust's compiler takes CPU names, not architecture levels, and its `v8.2a` feature is unstable.
 * An Arm level is therefore the generic CPU plus the features Armv8.2-A makes mandatory that
 * rustc names stably, and RCpc as in C. Its only option to tune for a CPU, `-Ztune-cpu`, is
 * unstable, so Rust code is scheduled for the oldest CPU of the level.
 */
const RUST_LEVEL: Readonly<Record<Level, readonly string[]>> = {
  "apple-m1": ["-Ctarget-cpu=apple-m1"],
  "armv8-a": ["-Ctarget-cpu=generic"],
  "armv8.2-a": [
    "-Ctarget-cpu=generic",
    "-Ctarget-feature=+crc,+lse,+rdm,+pan,+lor,+vh,+ras,+dpb,+rcpc",
  ],
  "x86-64-v2": ["-Ctarget-cpu=x86-64-v2"],
  "x86-64-v3": ["-Ctarget-cpu=x86-64-v3"],
};

/** What one of macOS and Linux adds to the flags every variant of both has. */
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

/**
 * The libc++ library and its runtime come from the toolchain layer and are linked into the
 * program, so it needs only glibc at run time. With `-static-libstdc++` the driver links libc++
 * statically but leaves libc++abi and libunwind to the `-Wl,-Bstatic` group.
 */
const ELF_HARDENING = ["-fuse-ld=lld", "-pie", "-Wl,-z,relro", "-Wl,-z,now", "-Wl,-z,noexecstack"];
const STATIC_LIBCXX = ["-stdlib=libc++", "-static-libstdc++", "-static-libgcc"];
const STATIC_RUNTIME = ["-rtlib=compiler-rt", "-unwindlib=libunwind"];
const STATIC_GROUP = ["-Wl,-Bstatic", "-lc++abi", "-lunwind", "-Wl,-Bdynamic"];
const LINUX_LINK = [...ELF_HARDENING, ...STATIC_LIBCXX, ...STATIC_RUNTIME, ...STATIC_GROUP];

/**
 * Rust links with `-nodefaultlibs`, so the driver adds no C++ library, and the Rust link names
 * the libc++ archives itself. An empty `CXXSTDLIB` stops the cc crate from adding `-lstdc++`.
 *
 * Debug information in a debug variant is compressed with zstd, which lld, gdb and lldb read,
 * and describes every type a file uses, as on macOS: clang otherwise leaves out the types
 * another file describes, such as those of libc++, which the toolchain builds without debug
 * information. Release math functions do not set `errno`, so that clang can inline them. The
 * release link folds functions whose code is the same and whose address nothing compares, stores
 * relative relocations packed, and merges strings that end another. rustc's link takes these
 * options too, since the application's final link is rustc's.
 */
const LINUX: UnixSystem = {
  compile: ["-fstack-clash-protection"],
  compileKind: {
    asan: [],
    debug: ["-gz=zstd", "-fstandalone-debug"],
    release: ["-fno-math-errno"],
  },
  cxx: ["-stdlib=libc++"],
  env: { CXXSTDLIB: "" },
  link: () => LINUX_LINK,
  linkKind: {
    asan: [],
    debug: [],
    release: ["-Wl,--icf=safe", "-Wl,-z,pack-relative-relocs", "-Wl,-O2"],
  },
  rustLink: () => [
    "-Clink-arg=-fuse-ld=lld",
    "-Clink-arg=-stdlib=libc++",
    "-Clink-arg=-l:libc++.a",
    "-Clink-arg=-l:libc++abi.a",
    "-Clink-arg=-lpthread",
  ],
};

const UNIX: Readonly<Record<Exclude<Platform["os"], "windows">, UnixSystem>> = {
  linux: LINUX,
  macos: MACOS,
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

/** What the SDK adds to the flags of one of macOS and Linux. */
interface SdkFlags {
  readonly options: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The toolchain's clang is LLVM's, which does not ask `xcrun` for the SDK as Xcode's clang does,
 * so a macOS variant names it: `-isysroot` on every compile and link line, and `SDKROOT` for a
 * build that runs the compiler without the flags, such as a configure script's test or Rust's
 * linker. Linux compiles against the system's headers.
 */
const sdkFlags = ({ ctx, platform, variant }: Input): SdkFlags => {
  if (platform.os !== "macos") {
    return { env: {}, options: [] };
  }
  const { sdk } = ctx;
  if (typeof sdk !== "string") {
    throw new RefusalError(`no flags for \`${variant.id}\` without the macOS SDK to build against`);
  }
  return { env: { SDKROOT: sdk }, options: ["-isysroot", sdk] };
};

const unixFlags = (input: Input, os: Exclude<Platform["os"], "windows">): Flags => {
  const { variant, platform, tc, ctx } = input;
  const system = UNIX[os];
  const sdk = sdkFlags(input);
  const cflags = [
    ...C_LEVEL[variant.level],
    ...UNIX_KIND[variant.kind],
    "-fstack-protector-strong",
    CONTROL_FLOW[platform.arch],
    "-fPIE",
    `-ffile-prefix-map=${ctx.buildRoot}=.`,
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
      ...UNIX_RUST_KIND[os][variant.kind],
      ...system.rustLink(tc),
      ...system.linkKind[variant.kind].map((arg) => `-Clink-arg=${arg}`),
      remapRust(input),
    ],
  };
};

const windowsFlags = (input: Input): Flags => {
  const { variant, platform, ctx } = input;
  const arch = MSVC_LEVEL[variant.level];
  if (typeof arch !== "string" || variant.kind === "asan") {
    throw new RefusalError(
      `no Windows flags for \`${variant.id}\`: Windows builds release and debug variants at ` +
        "x86-64-v2, x86-64-v3 or armv8.2-a",
    );
  }
  const cflags = [
    arch,
    ...MSVC_KIND[variant.kind],
    "/GS",
    "/guard:cf",
    "/Brepro",
    "/MT",
    // `cl` ignores `/pathmap:` without it, with warning D9007.
    "/experimental:deterministic",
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
      ...MSVC_LINK_KIND[variant.kind],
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

/** The compiler and linker flags, and the environment, a variant is built with. */
export const flagsFor = (variant: Variant, tc: Toolchain, ctx: FlagsContext): Flags => {
  const platform = PLATFORMS[variant.platform];
  const input = { ctx, platform, tc, variant };
  if (platform.os === "windows") {
    return windowsFlags(input);
  }
  return unixFlags(input, platform.os);
};
