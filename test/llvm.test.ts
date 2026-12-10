// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { checkLlvm, llvmOfRustc, missingFromNotes } from "../src/checks/llvm";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";

/** What `rustc -vV` printed for rustc 1.100.1 on macOS arm64. */
const RUSTC_VERBOSE = [
  "rustc 1.100.1 (20ddd0171 2026-11-25)",
  "binary: rustc",
  "commit-hash: 20ddd01716a87c0fcf06ae4752d85a4abc15bcdf",
  "commit-date: 2026-11-25",
  "host: aarch64-apple-darwin",
  "release: 1.100.1",
  "LLVM version: 23.1.5",
  "",
].join("\n");

test("llvmOfRustc reads the LLVM version rustc -vV prints", () => {
  expect(llvmOfRustc(RUSTC_VERBOSE)).toBe("23.1.5");
});

test("llvmOfRustc reads Windows line ends", () => {
  expect(llvmOfRustc(RUSTC_VERBOSE.replaceAll("\n", "\r\n"))).toBe("23.1.5");
});

test("llvmOfRustc refuses output without an LLVM version line", () => {
  expect(() => llvmOfRustc("rustc 1.100.1 (20ddd0171 2026-11-25)\n")).toThrow(RefusalError);
});

test("checkLlvm passes when rustc's LLVM is the platform's", () => {
  expect(() => {
    checkLlvm("23.1.5", "23.1.5");
  }).not.toThrow();
});

test("checkLlvm passes when rustc's LLVM is older than the platform's", () => {
  expect(() => {
    checkLlvm("23.1.4", "23.1.5");
  }).not.toThrow();
});

test("checkLlvm compares each part as a number", () => {
  expect(() => {
    checkLlvm("23.1.9", "23.1.10");
  }).not.toThrow();
});

test("checkLlvm refuses a newer rustc LLVM, naming both versions", () => {
  expect(() => {
    checkLlvm("24.0.0", "23.1.5");
  }).toThrow(RefusalError);
  expect(() => {
    checkLlvm("24.0.0", "23.1.5");
  }).toThrow(/24\.0\.0.*23\.1\.5|23\.1\.5.*24\.0\.0/u);
});

test("checkLlvm refuses a version that is not three numbers", () => {
  expect(() => {
    checkLlvm("23.1", "23.1.5");
  }).toThrow(RefusalError);
});

/** What `llvm-readobj --notes` prints for an archive of two x64 objects, one without marks. */
const ARCHIVE_NOTES = `File: t.a(a.o)
Format: elf64-x86-64
Arch: x86_64
AddressSize: 64bit
LoadName: <Not found>
NoteSections [
  NoteSection {
    Name: .note.gnu.property
    Offset: 0xA0
    Size: 0x20
    Notes [
      {
        Owner: GNU
        Data size: 0x10
        Type: NT_GNU_PROPERTY_TYPE_0 (property note)
        Property [
          x86 feature: IBT, SHSTK
        ]
      }
    ]
  }
]

File: t.a(b.o)
Format: elf64-x86-64
Arch: x86_64
AddressSize: 64bit
LoadName: <Not found>
NoteSections [
]
`;

test("missingFromNotes names each member without the wanted features", () => {
  expect(missingFromNotes(ARCHIVE_NOTES, ["IBT", "SHSTK"])).toEqual(["t.a(b.o): IBT, SHSTK"]);
});

test("missingFromNotes reads arm64 features", () => {
  const arm = ARCHIVE_NOTES.replace("x86 feature: IBT, SHSTK", "aarch64 feature: BTI, PAC");
  expect(missingFromNotes(arm, ["BTI", "PAC"])).toEqual(["t.a(b.o): BTI, PAC"]);
  expect(missingFromNotes(arm, ["IBT"])).toEqual(["t.a(a.o): IBT", "t.a(b.o): IBT"]);
});
