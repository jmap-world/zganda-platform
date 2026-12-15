// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { mapInBatches, run } from "../lib";
import type { BuildPath } from "./relocatable";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";

/**
 * A path of the build machine compiled into an executable or a shared library, as a default
 * directory or a file name, is one the program may open on a consumer's machine, where nothing
 * is there. The strings of every section are searched, except those of the debug information:
 * the prefix maps of the compile flags rewrite most of those, and a debugger only reads what is
 * left. ELF's symbol table, `.symtab` with its names in `.strtab`, is left out too: it is never
 * loaded, so a path in it is never opened and changes nothing the program does on a consumer's
 * machine. An assembler such as NASM names each object's source file there by the path it was
 * given, and no released NASM rewrites it. Every build runs in the same fixed work directory, so
 * the paths left there do not make two builds differ. The dynamic symbols a program loads are in
 * `.dynsym` and `.dynstr`, which are searched. Mach-O keeps its symbol table and debug map in no
 * section, and PE keeps its symbol table, when it has one, outside the sections, so neither is
 * searched either. Archives are not searched: a release variant's hold ThinLTO bitcode, whose
 * strings no tool lists by section, and what an archive compiles in is tested where a program is
 * built and run against the layers unpacked at another path.
 */

/**
 * The sections left out, none of which is loaded: DWARF's, `.debug_*` and `.zdebug_*` on ELF
 * and `__debug_*` and `__apple_*` on Mach-O, and ELF's symbol table, `.symtab` and `.strtab`.
 */
const LEFT_OUT = /^(?:\.z?debug|__debug|__apple_|\.symtab$|\.strtab$)/u;
const SECTION_NAME = /^\s*Name: (?<name>\S+) \(/gmu;
const NONE = 0;
const LINE_BREAK = /\r?\n/u;
const STRING_LINE = /^\[\s*[\da-f]+\] (?<text>.*)$/u;

/**
 * The names of the sections `llvm-readobj --sections` lists, but for the debug information and
 * ELF's symbol table.
 */
export const sectionsToSearch = (printed: string): string[] => {
  const names = new Set<string>();
  for (const { groups } of printed.matchAll(SECTION_NAME)) {
    const { name = "" } = groups ?? {};
    if (name !== "" && !LEFT_OUT.test(name)) {
      names.add(name);
    }
  }
  return [...names];
};

/**
 * The strings `llvm-readobj --string-dump` printed, one per line as `[ offset] text`, without its
 * headers, which name the file read.
 */
export const stringsOf = (printed: string): string[] =>
  printed.split(LINE_BREAK).flatMap((line) => {
    const { groups = {} } = STRING_LINE.exec(line) ?? {};
    const { text = "" } = groups;
    if (text === "") {
      return [];
    }
    return [text];
  });

/** The strings of a binary's sections that hold a needle, unloaded sections left out. */
const heldIn = async (
  readobj: string,
  path: string,
  needles: readonly string[],
): Promise<string[]> => {
  const sections = sectionsToSearch(await run([readobj, "--sections", path]));
  if (sections.length === NONE) {
    return [];
  }
  const printed = await run([readobj, ...sections.map((name) => `--string-dump=${name}`), path]);
  const held = stringsOf(printed).filter((text) => needles.some((needle) => text.includes(needle)));
  return [...new Set(held)].toSorted();
};

/**
 * The executables and shared libraries among `binaries`, by path relative to `prefix`, that hold
 * a needle outside their debug information and symbol table: one entry for each string that holds one, with the
 * whole string as the needle, so that a refusal names what the program would open.
 */
export const findCompiledPaths = async (
  prefix: string,
  binaries: readonly string[],
  checking: Readonly<{ needles: readonly string[]; readobj: string }>,
): Promise<BuildPath[]> => {
  const found = await mapInBatches(binaries, availableParallelism(), async (path) => {
    const held = await heldIn(checking.readobj, join(prefix, path), checking.needles);
    return held.map((text): BuildPath => ({ file: path, needle: text }));
  });
  return found.flat();
};
