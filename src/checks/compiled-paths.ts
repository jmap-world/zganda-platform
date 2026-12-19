// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { mapInBatches, run } from "../lib";
import type { BuildPath } from "./relocatable";
import { availableParallelism } from "node:os";
import { join } from "node:path/posix";
import { loadCommandStringsOf } from "./load-commands";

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
 * `.dynsym` and `.dynstr`, which are searched, and with them ELF's run path. Mach-O keeps its run
 * paths, install names and the libraries to load in load commands, which are in no section, so
 * the strings those commands hold are searched as well. Sections that take no bytes in the file
 * are not searched. Mach-O keeps its symbol table and debug map in no section, and PE keeps its
 * symbol table, when it has one, outside the sections, so neither is searched. Archives are not searched: a release variant's hold ThinLTO bitcode, whose
 * strings no tool lists by section, and what an archive compiles in is tested where a program is
 * built and run against the layers unpacked at another path. Strings are searched both as 8-bit
 * text and as UTF-16LE, in which Qt stores the strings it compiles in.
 */

/**
 * The sections left out, none of which is loaded: DWARF's, `.debug_*` and `.zdebug_*` on ELF
 * and `__debug_*` and `__apple_*` on Mach-O, and ELF's symbol table, `.symtab` and `.strtab`.
 */
const LEFT_OUT = /^(?:\.z?debug|__debug|__apple_|\.symtab$|\.strtab$)/u;
const SECTION_START = /^\s*Section \{$/mu;
const SECTION_NAME = /^\s*Name: (?<name>\S+) \(/mu;
const SECTION_TYPE = /^\s*Type: (?<type>.*)$/mu;
const SEGMENT = /^\s*Segment: /mu;
const TYPE_NUMBER = /(?<number>0x[\da-f]+)\)?$/iu;
/**
 * Mach-O's zero-fill section types, `S_ZEROFILL`, `S_GB_ZEROFILL` and `S_THREAD_LOCAL_ZEROFILL`,
 * as `llvm-readobj` prints them.
 */
const ZERO_FILL: ReadonlySet<string> = new Set(["0x1", "0xc", "0x12"]);
const NO_BITS = "SHT_NOBITS";
const NONE = 0;
const LINE_BREAK = /\r?\n/u;
const STRING_LINE = /^\[\s*(?<offset>[\da-f]+)\] (?<text>.*)$/u;
const HEX = 16;
/** The bytes of one UTF-16 code unit. */
const UTF16_UNIT = 2;
const SINGLE = 1;
/** What separates the runs while they are joined: no dumped string holds a zero byte. */
const RUN_BREAK = "\0";

/**
 * Whether a section takes no bytes in the file: ELF's `SHT_NOBITS` and Mach-O's zero-fill
 * sections, such as `.bss` and `__bss`. A Mach-O zero-fill section has file offset 0, so
 * `llvm-readobj --string-dump` would print the start of the file, the header and the load
 * commands, as if they were its strings, as far as the section's size reaches.
 */
const takesNoBytes = (section: string): boolean => {
  const { groups: { type = "" } = {} } = SECTION_TYPE.exec(section) ?? {};
  if (type.startsWith(NO_BITS)) {
    return true;
  }
  const { groups: { number = "" } = {} } = TYPE_NUMBER.exec(type) ?? {};
  return SEGMENT.test(section) && ZERO_FILL.has(number.toLowerCase());
};

/**
 * The names of the sections `llvm-readobj --sections` lists, but for the debug information, ELF's
 * symbol table and the sections that take no bytes in the file.
 */
export const sectionsToSearch = (printed: string): string[] => {
  const names = new Set<string>();
  for (const section of printed.split(SECTION_START)) {
    const { groups: { name = "" } = {} } = SECTION_NAME.exec(section) ?? {};
    if (name !== "" && !LEFT_OUT.test(name) && !takesNoBytes(section)) {
      names.add(name);
    }
  }
  return [...names];
};

/** A string `llvm-readobj --string-dump` printed, and its offset in the section. */
interface Dumped {
  readonly at: number;
  readonly text: string;
}

/** The strings `llvm-readobj --string-dump` printed, each with its offset, without its headers. */
const dumpedOf = (printed: string): Dumped[] =>
  printed.split(LINE_BREAK).flatMap((line) => {
    const { groups = {} } = STRING_LINE.exec(line) ?? {};
    const { offset = "", text = "" } = groups;
    if (text === "") {
      return [];
    }
    return [{ at: Number.parseInt(offset, HEX), text }];
  });

/**
 * The strings `llvm-readobj --string-dump` printed, one per line as `[ offset] text`, without its
 * headers, which name the file read.
 */
export const stringsOf = (printed: string): string[] =>
  dumpedOf(printed).map((entry) => entry.text);

/**
 * The UTF-16LE strings in what `llvm-readobj --string-dump` printed. It ends a string at each
 * zero byte, so a UTF-16LE string of ASCII characters, the form in which Qt's `QStringLiteral`
 * stores a path, is printed one character per line at every second offset. Each such run of two
 * or more characters is joined back into the string it was.
 */
export const utf16StringsOf = (printed: string): string[] => {
  const characters = dumpedOf(printed).filter((entry) => entry.text.length === SINGLE);
  const offsets = characters.map((entry) => entry.at);
  return characters
    .map(({ at, text }, index) => {
      if (at === (offsets[index - SINGLE] ?? Number.NaN) + UTF16_UNIT) {
        return text;
      }
      return `${RUN_BREAK}${text}`;
    })
    .join("")
    .split(RUN_BREAK)
    .filter((joined) => joined.length > SINGLE);
};

/** The 8-bit and UTF-16LE strings of a binary's sections, unloaded sections left out. */
const sectionStrings = async (readobj: string, path: string): Promise<string[]> => {
  const sections = sectionsToSearch(await run([readobj, "--sections", path]));
  if (sections.length === NONE) {
    return [];
  }
  const printed = await run([readobj, ...sections.map((name) => `--string-dump=${name}`), path]);
  return [...stringsOf(printed), ...utf16StringsOf(printed)];
};

/** The strings of a binary's sections and of its Mach-O load commands that hold a needle. */
const heldIn = async (
  readobj: string,
  path: string,
  needles: readonly string[],
): Promise<string[]> => {
  const strings = [...(await sectionStrings(readobj, path)), ...(await loadCommandStringsOf(path))];
  const held = strings.filter((text) => needles.some((needle) => text.includes(needle)));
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
