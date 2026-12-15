// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Kind, VARIANTS } from "../src/platform";
import { NO_VARIANTS, everyList, expectAll, expectNone, flagsOf } from "./flags-support";
import { expect, test } from "bun:test";

const variantsOf = (kind: Kind): readonly string[] =>
  VARIANTS.filter((variant) => variant.kind === kind).map((variant) => variant.id);
const isWindowsId = (id: string): boolean => id.startsWith("windows-");
const unixVariantsOf = (kind: Kind): readonly string[] =>
  variantsOf(kind).filter((id) => !isWindowsId(id));
const windowsVariantsOf = (kind: Kind): readonly string[] =>
  variantsOf(kind).filter((id) => isWindowsId(id));

const LIBCXX_MODE = "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_";

/** Flags that turn on a mitigation for speculative execution, with clang or MSVC. */
const isSpectreMitigation = (flag: string): boolean =>
  /^(?:\/Qspectre|-mspeculative-load-hardening|-mretpoline|-mharden-sls|-mfunction-return|-mindirect-branch|-mllvm=?-x86-speculative)/u.test(
    flag,
  );

const isSanitizer = (flag: string): boolean =>
  /(?:^|[-=/])f?sanitize|-Zsanitizer/u.test(flag) && !flag.startsWith("-fno-sanitize");

const isNdebug = (flag: string): boolean => flag === "-DNDEBUG" || flag === "/DNDEBUG";

test("debug keeps frame pointers in C, C++ and Rust and checks libc++ extensively", () => {
  for (const id of unixVariantsOf("debug")) {
    const flags = flagsOf(id);
    expectAll(flags.cflags, [
      "-Og",
      "-g",
      "-fno-omit-frame-pointer",
      "-mno-omit-leaf-frame-pointer",
      "-DQT_FORCE_ASSERTS",
      "-D_FORTIFY_SOURCE=3",
    ]);
    expectAll(flags.cxxflags, [`${LIBCXX_MODE}EXTENSIVE`]);
    expectNone(flags.cxxflags, [`${LIBCXX_MODE}FAST`, `${LIBCXX_MODE}DEBUG`]);
    expectAll(flags.rustflags, ["-Cforce-frame-pointers=yes"]);
  }
});

test("Linux debug compresses its debug information and describes every type it uses", () => {
  const wanted = ["-gz=zstd", "-fstandalone-debug"];
  for (const id of unixVariantsOf("debug").filter((name) => name.startsWith("linux-"))) {
    expectAll(flagsOf(id).cflags, wanted);
  }
  expectNone(everyList(flagsOf("macos-arm64-debug")), wanted);
});

test("Windows debug hardens MSVC's library without its debug iterators", () => {
  for (const id of windowsVariantsOf("debug")) {
    const flags = flagsOf(id);
    expectAll(flags.cxxflags, ["/D_MSVC_STL_HARDENING=1"]);
    expect(everyList(flags).filter((flag) => flag.includes("_ITERATOR_DEBUG_LEVEL"))).toEqual([]);
  }
});

test("ASan instruments for fuzzing, keeps every frame, asserts and checks libc++ in full", () => {
  const asan = variantsOf("asan");
  expect(asan.length).toBeGreaterThan(NO_VARIANTS);
  for (const id of asan) {
    const flags = flagsOf(id);
    expectAll(flags.cflags, [
      "-fsanitize=address,undefined",
      "-fsanitize=fuzzer-no-link",
      "-fno-optimize-sibling-calls",
      "-fno-omit-frame-pointer",
      "-DQT_FORCE_ASSERTS",
      "-O1",
      "-g",
    ]);
    expectAll(flags.cxxflags, [`${LIBCXX_MODE}DEBUG`]);
    expectNone(flags.cxxflags, [`${LIBCXX_MODE}FAST`, `${LIBCXX_MODE}EXTENSIVE`]);
  }
});

test("ASan links no libFuzzer, keeps UBSan recoverable and has no _FORTIFY_SOURCE", () => {
  for (const id of variantsOf("asan")) {
    const flags = flagsOf(id);
    const all = everyList(flags);
    expect(flags.ldflags.filter((flag) => /fuzzer(?!-no-link)/u.test(flag))).toEqual([]);
    expect(all.filter((flag) => flag.startsWith("-fno-sanitize-recover"))).toEqual([]);
    expect(all.filter((flag) => flag.includes("_FORTIFY_SOURCE"))).toEqual([]);
  }
});

test("release turns assertions off in its compiler's spelling, and only release does", () => {
  for (const id of unixVariantsOf("release")) {
    expect(flagsOf(id).cflags.filter((flag) => isNdebug(flag))).toEqual(["-DNDEBUG"]);
  }
  for (const id of windowsVariantsOf("release")) {
    expect(flagsOf(id).cflags.filter((flag) => isNdebug(flag))).toEqual(["/DNDEBUG"]);
  }
  for (const id of [...variantsOf("debug"), ...variantsOf("asan")]) {
    expect(everyList(flagsOf(id)).filter((flag) => isNdebug(flag))).toEqual([]);
  }
});

test("release has no sanitizer, forced assertion, variable initialisation or Spectre mitigation", () => {
  for (const id of variantsOf("release")) {
    const all = everyList(flagsOf(id));
    expect(all.filter((flag) => isSanitizer(flag))).toEqual([]);
    expect(all.filter((flag) => flag.includes("QT_FORCE_ASSERTS"))).toEqual([]);
    expect(all.filter((flag) => flag.includes("trivial-auto-var-init"))).toEqual([]);
    expect(all.filter((flag) => isSpectreMitigation(flag))).toEqual([]);
  }
});

test("release keeps libc++'s fast hardening, and MSVC's library hardening", () => {
  for (const id of unixVariantsOf("release")) {
    const flags = flagsOf(id);
    expectAll(flags.cxxflags, [`${LIBCXX_MODE}FAST`]);
    expectNone(flags.cxxflags, [`${LIBCXX_MODE}EXTENSIVE`, `${LIBCXX_MODE}DEBUG`]);
  }
  for (const id of windowsVariantsOf("release")) {
    expectAll(flagsOf(id).cxxflags, ["/D_MSVC_STL_HARDENING=1"]);
  }
});

test("release on macOS and Linux puts each function and object in its own section", () => {
  for (const id of unixVariantsOf("release")) {
    expectAll(flagsOf(id).cflags, ["-ffunction-sections", "-fdata-sections"]);
  }
});

test("Linux release folds identical code safely, packs relative relocations and drops errno from math", () => {
  const link = ["-Wl,--icf=safe", "-Wl,-z,pack-relative-relocs", "-Wl,-O2"];
  for (const id of unixVariantsOf("release").filter((name) => name.startsWith("linux-"))) {
    const flags = flagsOf(id);
    expectAll(flags.ldflags, link);
    expectAll(flags.cflags, ["-fno-math-errno"]);
  }
  expectNone(everyList(flagsOf("macos-arm64-release-apple-m1")), [...link, "-fno-math-errno"]);
  expectNone(everyList(flagsOf("linux-x64-debug")), [...link, "-fno-math-errno"]);
});

test("Windows release packages functions and data for the linker, which removes and folds them", () => {
  for (const id of windowsVariantsOf("release")) {
    const flags = flagsOf(id);
    expectAll(flags.cflags, ["/Gw", "/Gy"]);
    expectAll(flags.ldflags, ["/OPT:REF,ICF"]);
    expectAll(flags.rustflags, ["-Clink-arg=/OPT:REF,ICF"]);
  }
  expectNone(everyList(flagsOf("windows-x64-debug")), ["/Gw", "/OPT:REF,ICF"]);
});

test("Linux release passes its link options to rustc's link too, and no other kind does", () => {
  const link = ["-Wl,--icf=safe", "-Wl,-z,pack-relative-relocs", "-Wl,-O2"].map(
    (arg) => `-Clink-arg=${arg}`,
  );
  for (const id of unixVariantsOf("release").filter((name) => name.startsWith("linux-"))) {
    expectAll(flagsOf(id).rustflags, link);
  }
  for (const id of [...variantsOf("debug"), ...variantsOf("asan")]) {
    expectNone(flagsOf(id).rustflags, link);
  }
  expectNone(flagsOf("macos-arm64-release-apple-m1").rustflags, link);
});
