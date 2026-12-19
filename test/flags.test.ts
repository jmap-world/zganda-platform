// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  BUILD_ROOT,
  EPOCH,
  NO_VARIANTS,
  PREFIX,
  SDK,
  TOOLCHAIN,
  everyList,
  expectAll,
  expectNone,
  flagsOf,
} from "./flags-support";
import { VARIANTS, variantById } from "../src/platform";
import { expect, test } from "bun:test";
import { flagsFor } from "../src/flags";

const NOT_FOUND = -1;

test("linux-x64-release-x86-64-v3 is optimised, hardened and links libc++ statically", () => {
  const flags = flagsOf("linux-x64-release-x86-64-v3");
  expectAll(flags.cflags, [
    "-march=x86-64-v3",
    "-O2",
    "-flto=thin",
    "-D_FORTIFY_SOURCE=3",
    "-fstack-protector-strong",
    "-fstack-clash-protection",
    "-fcf-protection=full",
    "-fPIE",
    `-ffile-prefix-map=${BUILD_ROOT}=.`,
  ]);
  expectAll(flags.cxxflags, [
    "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST",
    "-stdlib=libc++",
  ]);
  expectAll(flags.ldflags, [
    "-fuse-ld=lld",
    "-pie",
    "-Wl,-z,relro",
    "-Wl,-z,now",
    "-Wl,-z,noexecstack",
    "-flto=thin",
    "-stdlib=libc++",
    "-static-libstdc++",
    "-static-libgcc",
    "-rtlib=compiler-rt",
    "-unwindlib=libunwind",
    "-Wl,-Bstatic",
    "-lc++abi",
    "-lunwind",
    "-Wl,-Bdynamic",
  ]);
  expectAll(flags.rustflags, [
    "-Ctarget-cpu=x86-64-v3",
    "-Clinker-plugin-lto",
    "-Clink-arg=-fuse-ld=lld",
    "-Clink-arg=-stdlib=libc++",
    "-Clink-arg=-l:libc++.a",
    "-Clink-arg=-l:libc++abi.a",
    "-Clink-arg=-lpthread",
  ]);
  expect(flags.env["SOURCE_DATE_EPOCH"]).toBe(String(EPOCH));
  expect(flags.env["CXXSTDLIB"]).toBe("");
  expectNone(everyList(flags), ["-O3", "-g"]);
});

test("the -Wl,-Bstatic group keeps libc++abi and libunwind inside it", () => {
  const { ldflags } = flagsOf("linux-x64-release-x86-64-v3");
  const start = ldflags.indexOf("-Wl,-Bstatic");
  const end = ldflags.indexOf("-Wl,-Bdynamic");
  for (const library of ["-lc++abi", "-lunwind"]) {
    expect(ldflags.indexOf(library)).toBeGreaterThan(start);
    expect(ldflags.indexOf(library)).toBeLessThan(end);
  }
});

test("linux-arm64-release-armv8-a uses branch protection, not x64's CET", () => {
  const flags = flagsOf("linux-arm64-release-armv8-a");
  expectAll(flags.cflags, ["-march=armv8-a", "-mbranch-protection=standard"]);
  expectAll(flags.ldflags, ["-stdlib=libc++", "-static-libstdc++", "-unwindlib=libunwind"]);
  expectAll(flags.rustflags, ["-Clink-arg=-l:libc++.a"]);
  expectNone(everyList(flags), ["-fcf-protection=full"]);
});

test("linux-arm64-release-armv8.2-a gives Rust the Armv8.2-A features by their stable names", () => {
  const flags = flagsOf("linux-arm64-release-armv8.2-a");
  expectAll(flags.rustflags, [
    "-Ctarget-cpu=generic",
    "-Ctarget-feature=+crc,+lse,+rdm,+pan,+lor,+vh,+ras,+dpb,+rcpc",
  ]);
});

test("Linux armv8.2-a adds RCpc in C and Rust and tunes for Neoverse N1", () => {
  const flags = flagsOf("linux-arm64-release-armv8.2-a");
  expectAll(flags.cflags, ["-march=armv8.2-a+rcpc", "-mtune=neoverse-n1"]);
  expect(flags.rustflags.some((flag) => /^-Ctarget-feature=.*\+rcpc\b/u.test(flag))).toBe(true);
});

test("Windows armv8.2-a adds RCpc to MSVC's architecture", () => {
  const flags = flagsOf("windows-arm64-release-armv8.2-a");
  expectAll(flags.cflags, ["/arch:armv8.2+rcpc"]);
  expectNone(flags.cflags, ["/arch:armv8.2"]);
});

test("armv8-a names RCpc nowhere", () => {
  for (const id of ["linux-arm64-release-armv8-a", "linux-arm64-debug", "linux-arm64-asan"]) {
    const flags = flagsOf(id);
    expect(everyList(flags).filter((flag) => flag.includes("rcpc"))).toEqual([]);
    expectAll(flags.cflags, ["-march=armv8-a"]);
  }
});

test("macOS keeps the M1 as its oldest CPU and tunes for the M5", () => {
  for (const id of ["macos-arm64-release-apple-m1", "macos-arm64-debug"]) {
    expectAll(flagsOf(id).cflags, ["-mcpu=apple-m1", "-mtune=apple-m5"]);
  }
});

test("no Rust flag uses rustc's unstable CPU tuning", () => {
  for (const variant of VARIANTS) {
    const flags = flagsFor(variant, TOOLCHAIN, {
      buildRoot: BUILD_ROOT,
      epoch: EPOCH,
      prefix: PREFIX,
      sdk: SDK,
    });
    expect(flags.rustflags.filter((flag) => flag.includes("tune-cpu"))).toEqual([]);
  }
});

test("linux-arm64-debug is lightly optimised, asserts, and has no LTO", () => {
  const flags = flagsOf("linux-arm64-debug");
  expectAll(flags.cflags, ["-Og", "-g", "-DQT_FORCE_ASSERTS", "-march=armv8-a"]);
  expectNone(everyList(flags), ["-flto=thin", "-Clinker-plugin-lto"]);
});

test("linux-x64-asan instruments compile and link, without _FORTIFY_SOURCE", () => {
  const flags = flagsOf("linux-x64-asan");
  const asan = ["-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-O1", "-g"];
  expectAll(flags.cflags, asan);
  expectAll(flags.ldflags, asan);
  expectAll(flags.rustflags, ["-Clink-arg=-fsanitize=address,undefined"]);
  expectNone(everyList(flags), ["-D_FORTIFY_SOURCE=3"]);
});

test(
  "macos-arm64-release-apple-m1 is hardened and uses LLVM's libLTO, without " +
    "-fstack-clash-protection, which clang ignores on Mach-O, nor -Clinker-plugin-lto",
  () => {
    const flags = flagsOf("macos-arm64-release-apple-m1");
    expectAll(flags.cflags, [
      "-mcpu=apple-m1",
      "-mmacosx-version-min=15.0",
      "-flto=thin",
      "-D_FORTIFY_SOURCE=3",
      "-fstack-protector-strong",
      "-mbranch-protection=standard",
    ]);
    expectAll(flags.cxxflags, ["-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST"]);
    expectAll(flags.ldflags, [`-Wl,-lto_library,${TOOLCHAIN.root}/lib/libLTO.dylib`]);
    expectAll(flags.rustflags, [
      "-Ctarget-cpu=apple-m1",
      `-Clink-arg=-Wl,-lto_library,${TOOLCHAIN.root}/lib/libLTO.dylib`,
    ]);
    expect(flags.env["MACOSX_DEPLOYMENT_TARGET"]).toBe("15.0");
    expect(flags.env["ZERO_AR_DATE"]).toBe("1");
    expectNone(everyList(flags), [
      "-fuse-ld=lld",
      "-stdlib=libc++",
      "-fstack-clash-protection",
      "-Clinker-plugin-lto",
    ]);
  },
);

test("a macOS variant compiles and links against the SDK it is given, and refuses to go without", () => {
  const flags = flagsOf("macos-arm64-release-apple-m1");
  expect(flags.cflags.join(" ")).toContain(`-isysroot ${SDK}`);
  expect(flags.ldflags.join(" ")).toContain(`-isysroot ${SDK}`);
  expect(flags.env["SDKROOT"]).toBe(SDK);
  expect(flagsOf("linux-arm64-debug").env["SDKROOT"]).toBeUndefined();
  expect(() =>
    flagsFor(variantById("macos-arm64-debug"), TOOLCHAIN, {
      buildRoot: BUILD_ROOT,
      epoch: EPOCH,
      prefix: PREFIX,
    }),
  ).toThrow("macOS SDK");
});

test("windows-x64-release-x86-64-v3 uses MSVC's flags and the hybrid C runtime", () => {
  const flags = flagsOf("windows-x64-release-x86-64-v3");
  expectAll(flags.cflags, [
    "/arch:AVX2",
    "/O2",
    "/GL",
    "/GS",
    "/guard:cf",
    "/Brepro",
    "/MT",
    "/experimental:deterministic",
    `/pathmap:${BUILD_ROOT}=.`,
    "/DWIN32",
    "/D_WINDOWS",
  ]);
  expectAll(flags.cxxflags, ["/D_MSVC_STL_HARDENING=1", "/EHsc", "/DWIN32", "/D_WINDOWS"]);
  expectNone(flags.cflags, ["/D_MSVC_STL_HARDENING=1", "/EHsc"]);
  expectAll(flags.ldflags, [
    "/LTCG",
    "/DYNAMICBASE",
    "/HIGHENTROPYVA",
    "/CETCOMPAT",
    "/guard:cf",
    "/Brepro",
    "/PDBALTPATH:%_PDB%",
    "/NODEFAULTLIB:libucrt.lib",
    "/DEFAULTLIB:ucrt.lib",
  ]);
  expectAll(flags.rustflags, [
    "-Ctarget-cpu=x86-64-v3",
    "-Ctarget-feature=+crt-static",
    "-Clink-arg=/LTCG",
    "-Clink-arg=/Brepro",
    "-Clink-arg=/PDBALTPATH:%_PDB%",
    "-Clink-arg=/NODEFAULTLIB:libucrt.lib",
    "-Clink-arg=/DEFAULTLIB:ucrt.lib",
  ]);
  expectNone(everyList(flags), ["-O2", "-Clinker-plugin-lto", "/MD"]);
});

test("windows-x64-release-x86-64-v2 maps x86-64-v2 to MSVC's public /arch:SSE4.2", () => {
  const flags = flagsOf("windows-x64-release-x86-64-v2");
  expectAll(flags.cflags, ["/arch:SSE4.2"]);
  expectAll(flags.rustflags, ["-Ctarget-cpu=x86-64-v2"]);
  expectNone(everyList(flags), ["/arch:AVX", "/arch:AVX2", "/d2archSSE42"]);
});

test("windows-arm64-release-armv8.2-a has control-flow guard but no CET", () => {
  const flags = flagsOf("windows-arm64-release-armv8.2-a");
  expectAll(flags.cflags, ["/arch:armv8.2+rcpc", "/guard:cf", "/O2", "/GL", "/MT"]);
  expectAll(flags.rustflags, ["-Ctarget-feature=+crt-static"]);
  expectNone(everyList(flags), ["/CETCOMPAT", "-Clink-arg=/CETCOMPAT"]);
});

test("windows-x64-debug keeps the release C runtime and has no /GL", () => {
  const flags = flagsOf("windows-x64-debug");
  expectAll(flags.cflags, ["/O1", "/Z7", "/DQT_FORCE_ASSERTS", "/MT"]);
  expectNone(everyList(flags), ["/GL", "/MD", "/MDd", "/MTd", "/LTCG", "-Clink-arg=/LTCG"]);
  expectAll(flags.rustflags, ["-Clink-arg=/Brepro", "-Clink-arg=/PDBALTPATH:%_PDB%"]);
});

test("every Windows variant, debug included, compiles with the security cookie of /GS", () => {
  const windows = VARIANTS.filter((variant) => variant.id.startsWith("windows-"));
  expect(windows.length).toBeGreaterThan(NO_VARIANTS);
  for (const variant of windows) {
    const flags = flagsFor(variant, TOOLCHAIN, {
      buildRoot: BUILD_ROOT,
      epoch: EPOCH,
      prefix: PREFIX,
      sdk: SDK,
    });
    expect(flags.cflags).toContain("/GS");
    expect(flags.cflags).not.toContain("/GS-");
  }
});

test("every variant sets SOURCE_DATE_EPOCH and gives Rust its CPU level", () => {
  for (const variant of VARIANTS) {
    const flags = flagsFor(variant, TOOLCHAIN, {
      buildRoot: BUILD_ROOT,
      epoch: EPOCH,
      prefix: PREFIX,
      sdk: SDK,
    });
    expect(flags.env["SOURCE_DATE_EPOCH"]).toBe(String(EPOCH));
    expect(flags.rustflags.some((flag) => flag.startsWith("-Ctarget-cpu="))).toBe(true);
  }
});

test("macOS and Linux map the prefix to a name of its own, and the build tree after it", () => {
  for (const id of ["macos-arm64-debug", "linux-arm64-debug", "linux-x64-release-x86-64-v3"]) {
    const { cflags } = flagsOf(id);
    const prefixMap = cflags.indexOf(`-ffile-prefix-map=${PREFIX}=zganda-platform`);
    expect(prefixMap).toBeGreaterThan(NOT_FOUND);
    expect(cflags.indexOf(`-ffile-prefix-map=${BUILD_ROOT}=.`)).toBeGreaterThan(prefixMap);
  }
});
