// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Kind, Level, Platform } from "./platform";

// The switches of MSVC that `flagsFor` builds a Windows variant's flags from.

/**
 * MSVC names x64 levels by their instruction set extension; `/arch:SSE4.2` enables SSE4.2, the
 * extension that x86-64-v2 adds to the SSE2 default.
 */
export const MSVC_LEVEL: Readonly<Partial<Record<Level, string>>> = {
  "armv8.2-a": "/arch:armv8.2",
  "x86-64-v2": "/arch:SSE4.2",
  "x86-64-v3": "/arch:AVX2",
};

/**
 * What CMake puts in its MSVC default flags, which a project's own flags replace: the macros many
 * projects test to find Windows.
 */
export const MSVC_PROJECT_DEFINES = ["/DWIN32", "/D_WINDOWS"];

/**
 * Debug information goes into each object (`/Z7`), so that a static library carries it. With
 * `/Zi` an object names a PDB that the prefix does not ship, and objects built in different
 * directories name the same relative `vc140.pdb`, which link.exe then reads as corrupt.
 */
export const MSVC_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: ["/O1", "/Z7", "/DQT_FORCE_ASSERTS"],
  release: ["/O2", "/GL"],
};

export const MSVC_LINK_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: ["/DEBUG"],
  release: ["/LTCG"],
};

/**
 * The libraries hold `/GL` objects, which link.exe links only with `/LTCG`. A debug link adds
 * nothing here: rustc passes `/DEBUG` itself when it emits debug information.
 */
export const MSVC_RUST_LINK_KIND: Readonly<Record<Exclude<Kind, "asan">, readonly string[]>> = {
  debug: [],
  release: ["/LTCG"],
};

/** CET shadow stacks exist on x64 only. */
export const MSVC_ARCH_LINK: Readonly<Record<Platform["arch"], readonly string[]>> = {
  arm64: [],
  x64: ["/CETCOMPAT"],
};

/**
 * Every Windows program links the VC runtime statically and takes the Universal CRT from the
 * system. Libraries built `/MT` ask for the static Universal CRT, so the final link swaps it for
 * the shared one.
 */
export const UCRT_FROM_SYSTEM = ["/NODEFAULTLIB:libucrt.lib", "/DEFAULTLIB:ucrt.lib"];

/**
 * `cl`'s path map, with backslashes only: `cl` maps a path back through it to reopen what it
 * wrote, and MSVC 14.52's code generator, compiling with /GL, cannot open a path that holds a
 * forward slash (C1083).
 */
export const pathMapOf = (root: string): string => `/pathmap:${root.replaceAll("/", "\\")}=.`;
