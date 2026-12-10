// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "../lib";
import { file } from "bun";

/** The format of a linked binary. */
export type BinaryFormat = "elf" | "macho" | "pe";

/** The first bytes of a file. */
type Header = readonly number[];

const HEADER_BYTES = 64;
const START = 0;
const SHORT = 2;
const WORD = 4;
const BYTE = 256;

// ELF: the magic, the byte order at offset 5 (2 is big-endian), the object type at offset 16.
const ELF_MAGIC = "\u007FELF";
const ELF_DATA = 5;
const ELF_BIG_ENDIAN = 2;
const ELF_TYPE = 16;
const ET_EXEC = 2;
const ET_DYN = 3;

// Mach-O: the 32-bit and 64-bit magics as little-endian files hold them; the type at offset 12.
const MACHO_MAGICS: ReadonlySet<string> = new Set(["Îúíþ", "Ïúíþ"]);
const MACHO_FILE_TYPE = 12;
const MH_EXECUTE = 2;
const MH_DYLIB = 6;
const MH_BUNDLE = 8;

/*
 * A universal Mach-O file starts with a big-endian magic that Java class files share. In a
 * universal file the next word counts its architectures, a small number; in a class file it holds
 * the class format's versions, of which the major alone is 45 or more.
 */
const FAT_MAGICS: ReadonlySet<string> = new Set([
  "\u00CA\u00FE\u00BA\u00BE",
  "\u00CA\u00FE\u00BA\u00BF",
]);
const FAT_COUNT = 4;
const MOST_ARCHITECTURES = 20;

// PE: the DOS header's `MZ`, which holds at offset 60 the offset of the `PE\0\0` signature.
const DOS_MAGIC = "MZ";
const PE_POINTER = 60;
const PE_SIGNATURE = "PE\u0000\u0000";

/** The bytes from `at` as Latin-1 text, one character per byte. */
const textAt = (head: Header, at: number, length: number): string =>
  String.fromCodePoint(...head.slice(at, at + length));

/** The unsigned number the bytes hold, in the byte order given. */
const numberOf = (bytes: Header, little: boolean): number => {
  const ordered = [...bytes];
  if (little) {
    ordered.reverse();
  }
  return ordered.reduce((total, byte) => total * BYTE + byte, START);
};

/** The unsigned little-endian number of `length` bytes at `at`. */
const littleAt = (head: Header, at: number, length: number): number =>
  numberOf(head.slice(at, at + length), true);

/** Whether the header begins with the ELF magic, and is an executable or a shared object. */
const isLinkedElf = (head: Header): boolean => {
  if (textAt(head, START, WORD) !== ELF_MAGIC) {
    return false;
  }
  const little = head[ELF_DATA] !== ELF_BIG_ENDIAN;
  const type = numberOf(head.slice(ELF_TYPE, ELF_TYPE + SHORT), little);
  return type === ET_EXEC || type === ET_DYN;
};

/** Whether the header is a thin Mach-O executable, dynamic library or bundle. */
const isLinkedMachO = (head: Header): boolean => {
  if (!MACHO_MAGICS.has(textAt(head, START, WORD))) {
    return false;
  }
  const type = littleAt(head, MACHO_FILE_TYPE, WORD);
  return type === MH_EXECUTE || type === MH_DYLIB || type === MH_BUNDLE;
};

/** Whether the header is a universal Mach-O file, and not a Java class file. */
const isUniversalMachO = (head: Header): boolean => {
  if (!FAT_MAGICS.has(textAt(head, START, WORD))) {
    return false;
  }
  return numberOf(head.slice(FAT_COUNT, FAT_COUNT + WORD), false) < MOST_ARCHITECTURES;
};

/** Whether the header is a thin linked Mach-O file; a universal one is refused, naming it. */
const isMachOImage = (path: string, head: Header): boolean => {
  if (isUniversalMachO(head)) {
    throw new RefusalError(
      `${path} is a universal Mach-O file, whose architectures the hardening checks do not read`,
    );
  }
  return isLinkedMachO(head);
};

/** Whether the file is a PE image: a DOS header whose pointer leads to the `PE\0\0` signature. */
const isPeImage = async (path: string, head: Header): Promise<boolean> => {
  if (textAt(head, START, SHORT) !== DOS_MAGIC) {
    return false;
  }
  const at = littleAt(head, PE_POINTER, WORD);
  const signature = await file(path)
    .slice(at, at + WORD)
    .bytes();
  return textAt([...signature], START, WORD) === PE_SIGNATURE;
};

/** The first bytes of a file, or fewer for a shorter file. */
const headerOf = async (path: string): Promise<Header> => {
  const bytes = await file(path).slice(START, HEADER_BYTES).bytes();
  return [...bytes];
};

/** Whether a file is a universal Mach-O file: a binary or an archive of several architectures. */
export const isUniversalFile = async (path: string): Promise<boolean> => {
  const head = await headerOf(path);
  return head.length >= FAT_COUNT + WORD && isUniversalMachO(head);
};

/**
 * The format of a linked binary: an ELF executable or shared object, a Mach-O executable, dylib
 * or bundle, or a PE executable or DLL. Any other file is `none`: an object file, a static
 * archive (`!<arch>`, which holds objects or LLVM bitcode, as `.a` and `.lib` files and import
 * libraries do), a script or a data file. None of those is loaded as it is, so no linker has
 * given it the properties the hardening checks read. A universal Mach-O file is refused: every
 * platform is built for one architecture, and its slices are not checked one by one, so passing
 * it over would let an unchecked binary through.
 */
export const linkedFormatOf = async (path: string): Promise<BinaryFormat | "none"> => {
  const head = await headerOf(path);
  if (head.length < HEADER_BYTES) {
    return "none";
  }
  if (isLinkedElf(head)) {
    return "elf";
  }
  if (isMachOImage(path, head)) {
    return "macho";
  }
  if (await isPeImage(path, head)) {
    return "pe";
  }
  return "none";
};

/** The format of a linked binary, or a refusal for a file that is none. */
export const formatOf = async (path: string): Promise<BinaryFormat> => {
  const format = await linkedFormatOf(path);
  if (format === "none") {
    throw new RefusalError(`${path} is not an executable or a shared library`);
  }
  return format;
};
