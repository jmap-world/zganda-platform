// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { TextDecoder } from "node:util";
import { file } from "bun";

/**
 * The paths and names a Mach-O file's load commands hold: run paths, the libraries to load, its
 * own install name, the dynamic linker. The loader reads them when the program starts, but they
 * are in no section, so the strings of the sections do not show them. An ELF file keeps the same
 * facts in `.dynstr`, which is read with the other sections. Every Apple target is
 * little-endian, so the numbers are read in that order.
 */

type Bytes = readonly number[];

const MH_MAGIC = 0xfe_ed_fa_ce;
const MH_MAGIC_64 = 0xfe_ed_fa_cf;
/** The size of `mach_header` and of `mach_header_64`, after which the load commands start. */
const HEADER_32 = 28;
const HEADER_64 = 32;
const HEADER_SIZES: ReadonlyMap<number, number> = new Map([
  [MH_MAGIC, HEADER_32],
  [MH_MAGIC_64, HEADER_64],
]);
const START = 0;
const WORD = 4;
const BYTE = 256;
const NCMDS_AT = 16;
const SIZEOFCMDS_AT = 20;
/** A load command starts with its type and its size; the offset of an `lc_str` comes next. */
const CMDSIZE_AT = 4;
const LC_STR_AT = 8;
const SMALLEST_COMMAND = 8;
/** The flag that marks a command the loader must understand; it does not change the layout. */
const LC_REQ_DYLD = 0x80_00_00_00;
const NUL = 0;
const NONE = 0;
const ONE = 1;

/** The commands whose third word is the offset of an `lc_str`, from `<mach-o/loader.h>`. */
const LC_LOAD_DYLIB = 0x0c;
const LC_ID_DYLIB = 0x0d;
const LC_LOAD_DYLINKER = 0x0e;
const LC_ID_DYLINKER = 0x0f;
const LC_PREBOUND_DYLIB = 0x10;
const LC_SUB_FRAMEWORK = 0x12;
const LC_SUB_UMBRELLA = 0x13;
const LC_SUB_CLIENT = 0x14;
const LC_SUB_LIBRARY = 0x15;
const LC_LOAD_WEAK_DYLIB = 0x18;
const LC_RPATH = 0x1c;
const LC_REEXPORT_DYLIB = 0x1f;
const LC_LAZY_LOAD_DYLIB = 0x20;
const LC_LOAD_UPWARD_DYLIB = 0x23;
const LC_DYLD_ENVIRONMENT = 0x27;
const STRING_COMMANDS: ReadonlySet<number> = new Set([
  LC_LOAD_DYLIB,
  LC_ID_DYLIB,
  LC_LOAD_DYLINKER,
  LC_ID_DYLINKER,
  LC_PREBOUND_DYLIB,
  LC_SUB_FRAMEWORK,
  LC_SUB_UMBRELLA,
  LC_SUB_CLIENT,
  LC_SUB_LIBRARY,
  LC_LOAD_WEAK_DYLIB,
  LC_RPATH,
  LC_REEXPORT_DYLIB,
  LC_LAZY_LOAD_DYLIB,
  LC_LOAD_UPWARD_DYLIB,
  LC_DYLD_ENVIRONMENT,
]);

/** The unsigned little-endian 32-bit number at `at`, or 0 past the end. */
const wordAt = (bytes: Bytes, at: number): number =>
  bytes.slice(at, at + WORD).reduceRight((total, byte) => total * BYTE + byte, START);

/** The size of the header the bytes start with, or 0 for bytes that are no thin Mach-O file. */
const headerSizeOf = (bytes: Bytes): number => HEADER_SIZES.get(wordAt(bytes, START)) ?? NONE;

/** The `lc_str` of the command at `at`, or none for a command that holds no string. */
const stringOf = (bytes: Bytes, at: number): string[] => {
  if (!STRING_COMMANDS.has(wordAt(bytes, at) % LC_REQ_DYLD)) {
    return [];
  }
  // A terminator of its own, for a string that fills the command to its end.
  const held = [
    ...bytes.slice(at + wordAt(bytes, at + LC_STR_AT), at + wordAt(bytes, at + CMDSIZE_AT)),
    NUL,
  ];
  const text = new Uint8Array(held.slice(START, held.indexOf(NUL)));
  return [new TextDecoder().decode(text)];
};

/** The offset of each load command that fits in the bytes, after a header of `headerSize`. */
const commandsOf = (bytes: Bytes, headerSize: number): number[] => {
  const offsets: number[] = [];
  let at = headerSize;
  for (let left = wordAt(bytes, NCMDS_AT); left > NONE; left -= ONE) {
    const size = wordAt(bytes, at + CMDSIZE_AT);
    if (size < SMALLEST_COMMAND || at + size > bytes.length) {
      break;
    }
    offsets.push(at);
    at += size;
  }
  return offsets;
};

/**
 * The strings the load commands in `bytes` hold, which start with the Mach-O header. Bytes that
 * are no thin Mach-O file hold none, and reading stops at a command that does not fit.
 */
export const loadCommandStrings = (bytes: Bytes): string[] => {
  const headerSize = headerSizeOf(bytes);
  if (headerSize === NONE) {
    return [];
  }
  return commandsOf(bytes, headerSize).flatMap((at) => stringOf(bytes, at));
};

/** The strings the load commands of the file at `path` hold, or none for a file that is no Mach-O. */
export const loadCommandStringsOf = async (path: string): Promise<string[]> => {
  const head = [...(await file(path).slice(START, HEADER_64).bytes())];
  const headerSize = headerSizeOf(head);
  if (headerSize === NONE) {
    return [];
  }
  const end = headerSize + wordAt(head, SIZEOFCMDS_AT);
  return loadCommandStrings([...(await file(path).slice(START, end).bytes())]);
};
