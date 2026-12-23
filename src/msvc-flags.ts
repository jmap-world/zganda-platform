// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Kind, Level, Platform } from "./platform";

// The switches of MSVC that `flagsFor` builds a Windows variant's flags from.

/**
 * MSVC names x64 levels by their instruction set extension; `/arch:SSE4.2` enables SSE4.2, the
 * extension that x86-64-v2 adds to the SSE2 default. `/arch:armv8.2` turns RCpc on only when it
 * is named, as in clang's flags of the same level.
 */
export const MSVC_LEVEL: Readonly<Partial<Record<Level, string>>> = {
  "armv8.2-a": "/arch:armv8.2+rcpc",
  "x86-64-v2": "/arch:SSE4.2",
  "x86-64-v3": "/arch:AVX2",
};

/**
 * What CMake puts in its MSVC default flags, which a project's own flags replace: the macros many
 * projects test to find Windows.
 */
export const MSVC_PROJECT_DEFINES = ["/DWIN32", "/D_WINDOWS"];

/**
 * Whole program optimisation: the object holds the compiler's intermediate code, which link.exe
 * compiles with `/LTCG` at the final link. The layers' own C and C++ take it, but for FFmpeg's,
 * whose recipe gives the reason (`src/recipes/configure.ts`). Cargo's build scripts compile a
 * consumer's C and C++ into archives that rustc copies into the crate's rlib, and rustc writes
 * the rlib's symbol index without the symbols of such objects, which it cannot read, so link.exe
 * would find none of their definitions. Objects compiled without it link beside the layers' own.
 */
export const WHOLE_PROGRAM = "/GL";

/**
 * Debug information goes into each object (`/Z7`), so that a static library carries it. With
 * `/Zi` an object names a PDB that the prefix does not ship, and objects built in different
 * directories name the same relative `vc140.pdb`, which link.exe then reads as corrupt.
 *
 * Release turns C's `assert` off with `NDEBUG`, which nothing else does: the builds add no flags
 * of their own for a build type. It puts each function (`/Gy`) and each global (`/Gw`) in a
 * section of its own, which the link removes when nothing uses it and folds when it equals
 * another.
 */
export const MSVC_KIND: Readonly<Record<Kind, readonly string[]>> = {
  debug: ["/O1", "/Z7", "/DQT_FORCE_ASSERTS"],
  release: ["/O2", WHOLE_PROGRAM, "/DNDEBUG", "/Gy", "/Gw"],
};

/**
 * The linker removes unused sections and folds equal ones by default, but not when `/DEBUG` is
 * given, as rustc does whenever it emits debug information; release names both.
 */
const OPTIMISE_LINK = "/OPT:REF,ICF";

/**
 * `/DEBUG` implies incremental linking, which gives a program a table of jumps to its functions.
 * On arm64 link.exe leaves the unused last bytes of each entry as it found them in memory, so two
 * links of the same objects differ. A layer's program is linked once and gains nothing from an
 * incremental link. A consumer, which links again after each change, keeps it. Release needs no
 * such option: `/OPT:REF` turns incremental linking off.
 */
export const FULL_LINK = "/INCREMENTAL:NO";

export const MSVC_LINK_KIND: Readonly<Record<Kind, readonly string[]>> = {
  debug: ["/DEBUG", FULL_LINK],
  release: ["/LTCG", OPTIMISE_LINK],
};

/**
 * The libraries hold `/GL` objects, which link.exe links only with `/LTCG`. A debug link adds
 * nothing here: rustc passes `/DEBUG` itself when it emits debug information.
 */
export const MSVC_RUST_LINK_KIND: Readonly<Record<Kind, readonly string[]>> = {
  debug: [],
  release: ["/LTCG", OPTIMISE_LINK],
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
