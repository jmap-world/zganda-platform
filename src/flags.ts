// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Kind, type Level, PLATFORMS, type Platform, type Variant } from "./platform";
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
}

interface Input {
  readonly variant: Variant;
  readonly platform: Platform;
  readonly tc: Toolchain;
  readonly ctx: FlagsContext;
}

const OLDEST_MACOS = "15.0";

const C_LEVEL: Readonly<Record<Level, string>> = {
  "apple-m1": "-mcpu=apple-m1",
  "armv8-a": "-march=armv8-a",
  "armv8.2-a": "-march=armv8.2-a",
  "x86-64-v2": "-march=x86-64-v2",
  "x86-64-v3": "-march=x86-64-v3",
};

/**
 * MSVC names x64 levels by their instruction set extension; `/arch:SSE4.2` enables SSE4.2, the
 * extension that x86-64-v2 adds to the SSE2 default.
 */
const MSVC_LEVEL: Readonly<Partial<Record<Level, string>>> = {
  "armv8.2-a": "/arch:armv8.2",
  "x86-64-v2": "/arch:SSE4.2",
  "x86-64-v3": "/arch:AVX2",
};

/**
 * Rust's compiler takes CPU names, not architecture levels, and its `v8.2a` feature is unstable.
 * An Arm level is therefore the generic CPU plus the features Armv8.2-A makes mandatory that
 * rustc names stably.
 */
const RUST_LEVEL: Readonly<Record<Level, readonly string[]>> = {
  "apple-m1": ["-Ctarget-cpu=apple-m1"],
  "armv8-a": ["-Ctarget-cpu=generic"],
  "armv8.2-a": ["-Ctarget-cpu=generic", "-Ctarget-feature=+crc,+lse,+rdm,+pan,+lor,+vh,+ras,+dpb"],
  "x86-64-v2": ["-Ctarget-cpu=x86-64-v2"],
  "x86-64-v3": ["-Ctarget-cpu=x86-64-v3"],
};

const CONTROL_FLOW: Readonly<Record<Platform["arch"], string>> = {
  arm64: "-mbranch-protection=standard",
  x64: "-fcf-protection=full",
};

const THIN_LTO = "-flto=thin";
const SANITIZERS = ["-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-O1", "-g"];
const FORTIFY = "-D_FORTIFY_SOURCE=3";

/**
 * Compile flags by kind on macOS and Linux. The ASan variants leave out `_FORTIFY_SOURCE`:
 * fortified calls go to glibc's checked functions, which AddressSanitizer does not intercept.
 */
const UNIX_KIND: Readonly<Record<Kind, readonly string[]>> = {
  asan: SANITIZERS,
  debug: ["-Og", "-g", "-DQT_FORCE_ASSERTS", FORTIFY],
  release: ["-O2", THIN_LTO, FORTIFY],
};

const UNIX_LINK_KIND: Readonly<Record<Kind, readonly string[]>> = {
  asan: SANITIZERS,
  debug: [],
  release: [THIN_LTO],
};

/**
 * In release, the C inside Rust crates and the platform's C are optimised together. Rust links
 * with `-nodefaultlibs`, and clang adds the sanitizer runtimes only when `-fsanitize=` is on the
 * link line, so the ASan variants pass it to the link; without it the instrumented libraries
 * leave `__asan_*` and `__ubsan_*` undefined.
 */
const UNIX_RUST_KIND: Readonly<Record<Kind, readonly string[]>> = {
  asan: ["-Clink-arg=-fsanitize=address,undefined"],
  debug: [],
  release: ["-Clinker-plugin-lto"],
};

/** What one of macOS and Linux adds to the flags every variant of both has. */
interface UnixSystem {
  readonly compile: readonly string[];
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
 * timestamps.
 */
const MACOS: UnixSystem = {
  compile: [MACOS_DEPLOYMENT],
  cxx: [],
  env: { MACOSX_DEPLOYMENT_TARGET: OLDEST_MACOS, ZERO_AR_DATE: "1" },
  link: (tc) => [MACOS_DEPLOYMENT, ltoLibrary(tc)],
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
 */
const LINUX: UnixSystem = {
  compile: ["-fstack-clash-protection"],
  cxx: ["-stdlib=libc++"],
  env: { CXXSTDLIB: "" },
  link: () => LINUX_LINK,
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

const MSVC_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: ["/O1", "/Zi", "/DQT_FORCE_ASSERTS"],
  release: ["/O2", "/GL"],
};

const MSVC_LINK_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: ["/DEBUG"],
  release: ["/LTCG"],
};

/**
 * The libraries hold `/GL` objects, which link.exe links only with `/LTCG`. A debug link adds
 * nothing here: rustc passes `/DEBUG` itself when it emits debug information.
 */
const MSVC_RUST_LINK_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: [],
  release: ["/LTCG"],
};

/** CET shadow stacks exist on x64 only. */
const MSVC_ARCH_LINK: Readonly<Record<Platform["arch"], readonly string[]>> = {
  arm64: [],
  x64: ["/CETCOMPAT"],
};

/**
 * Every Windows program links the VC runtime statically and takes the Universal CRT from the
 * system. Libraries built `/MT` ask for the static Universal CRT, so the final link swaps it for
 * the shared one.
 */
const UCRT_FROM_SYSTEM = ["/NODEFAULTLIB:libucrt.lib", "/DEFAULTLIB:ucrt.lib"];

const toolEnv = ({ tc, ctx }: Input): Record<string, string> => ({
  AR: tc.ar,
  CC: tc.cc,
  CXX: tc.cxx,
  NM: tc.nm,
  RANLIB: tc.ranlib,
  SOURCE_DATE_EPOCH: String(ctx.epoch),
});

const remapRust = ({ ctx }: Input): string => `--remap-path-prefix=${ctx.buildRoot}=.`;

const unixFlags = (input: Input, system: UnixSystem): Flags => {
  const { variant, platform, tc, ctx } = input;
  const cflags = [
    C_LEVEL[variant.level],
    ...UNIX_KIND[variant.kind],
    "-fstack-protector-strong",
    CONTROL_FLOW[platform.arch],
    "-fPIE",
    `-ffile-prefix-map=${ctx.buildRoot}=.`,
    ...system.compile,
  ];
  return {
    cflags,
    cxxflags: [...cflags, "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST", ...system.cxx],
    env: Object.assign(toolEnv(input), system.env),
    ldflags: [...system.link(tc), ...UNIX_LINK_KIND[variant.kind]],
    rustflags: [
      ...RUST_LEVEL[variant.level],
      ...UNIX_RUST_KIND[variant.kind],
      ...system.rustLink(tc),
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
    `/pathmap:${ctx.buildRoot}=.`,
  ];
  const finalLink = [
    ...MSVC_ARCH_LINK[platform.arch],
    "/Brepro",
    "/PDBALTPATH:%_PDB%",
    ...UCRT_FROM_SYSTEM,
  ];
  return {
    cflags,
    cxxflags: [...cflags, "/D_MSVC_STL_HARDENING=1"],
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
  return unixFlags(input, UNIX[platform.os]);
};
