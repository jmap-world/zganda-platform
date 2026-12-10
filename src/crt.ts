// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, sourceOf } from "./pins";
import { RefusalError, run } from "./lib";
import { basename, join } from "node:path/posix";
import { copyFile, mkdir } from "node:fs/promises";
import { fetchSource, unpackMember } from "./fetch";
import { URL } from "node:url";

/**
 * The C run-time start and end objects of compiler-rt, `clang_rt.crtbegin.o` and
 * `clang_rt.crtend.o`, which clang links into every program and shared library on Linux with
 * `-rtlib=compiler-rt`. lld gives the output a GNU property, such as x86's IBT and SHSTK, only
 * when every input has it, and LLVM's release archive builds these two objects without
 * `-fcf-protection`. They are built again here from the same release's source, with the
 * variant's flags, and put in place of the archive's.
 */

export interface CrtObjects {
  readonly crtbegin: string;
  readonly crtend: string;
}

export interface CrtRequest {
  /** The `llvm-project-<version>.src` directory, which holds `compiler-rt/`. */
  readonly source: string;
  /** The clang that compiles them, the toolchain's `cc`. */
  readonly cc: string;
  /** The variant's C flags. */
  readonly cflags: readonly string[];
  /** The directory the two objects are written to. */
  readonly out: string;
}

/** Where the two sources are in the llvm-project tree. */
export const CRT_SOURCE_DIR = "compiler-rt/lib/builtins";
const NAMES = ["crtbegin", "crtend"] as const;
const SOURCE_SUFFIX = ".src.tar.xz";
const ARCHIVE_SUFFIX = ".tar.xz";
const START = 0;

/**
 * The flags compiler-rt's own build gives these two objects: C11, `.init_array` instead of
 * `.ctors`, frame registration for the unwinder, and position-independent code, since they are
 * linked into shared libraries too.
 */
const COMPILER_RT_FLAGS = [
  "-std=c11",
  "-DCRT_HAS_INITFINI_ARRAY",
  "-DEH_USE_FRAME_REGISTRY",
  "-fPIC",
  "-Wno-pedantic",
];

/**
 * The variant's C flags as these two objects take them. ThinLTO is left out: the linker must place
 * `crtbegin.o` first and `crtend.o` last among the inputs, and bitcode would be merged into one
 * object with the rest of the program. `-fPIE` is left out for `-fPIC`.
 */
export const crtFlags = (cflags: readonly string[]): string[] => [
  ...COMPILER_RT_FLAGS,
  ...cflags.filter((flag) => !flag.startsWith("-flto") && flag !== "-fPIE"),
  "-fPIC",
];

/** Compiles `clang_rt.crtbegin.o` and `clang_rt.crtend.o` from the source into `out`. */
export const buildCrtObjects = async (request: CrtRequest): Promise<CrtObjects> => {
  await mkdir(request.out, { recursive: true });
  const [crtbegin = "", crtend = ""] = await Promise.all(
    NAMES.map(async (name) => {
      const object = join(request.out, `clang_rt.${name}.o`);
      const source = join(request.source, CRT_SOURCE_DIR, `${name}.c`);
      await run([request.cc, ...crtFlags(request.cflags), "-c", source, "-o", object]);
      return object;
    }),
  );
  return { crtbegin, crtend };
};

/**
 * Puts the objects in place of those clang links: in its run-time directory, which
 * `-print-runtime-dir` names, inside the toolchain.
 */
export const replaceCrtObjects = async (cc: string, objects: CrtObjects): Promise<string> => {
  const printed = await run([cc, "-print-runtime-dir"]);
  const dir = printed.trim();
  await copyFile(objects.crtbegin, join(dir, "clang_rt.crtbegin.o"));
  await copyFile(objects.crtend, join(dir, "clang_rt.crtend.o"));
  return dir;
};

/**
 * The one top-level directory of the pinned llvm-project source archive,
 * `llvm-project-<version>.src`, named after the archive.
 */
export const sourceTopOf = (llvm: Component): string => {
  const name = basename(new URL(sourceOf(llvm, "source").url).pathname);
  if (!name.endsWith(SOURCE_SUFFIX)) {
    throw new RefusalError(`the LLVM source archive is not a \`${SOURCE_SUFFIX}\`: ${name}`);
  }
  return name.slice(START, -ARCHIVE_SUFFIX.length);
};

/**
 * Unpacks only the two sources from the pinned llvm-project source archive into `dest`, and
 * returns the `llvm-project-<version>.src` directory there, for a build that has no unpacked
 * source tree of its own.
 */
export const unpackCrtSources = async (
  llvm: Component,
  cache: string,
  dest: string,
): Promise<string> => {
  const archive = await fetchSource(llvm, "source", cache);
  const top = sourceTopOf(llvm);
  await Promise.all(
    NAMES.map(async (base) => {
      await unpackMember(archive, `${top}/${CRT_SOURCE_DIR}/${base}.c`, dest);
    }),
  );
  return join(dest, top);
};
