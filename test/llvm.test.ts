// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, describe, expect, test } from "bun:test";
import { checkLlvm, checkMarks, llvmOfRustc, missingFromNotes } from "../src/checks/llvm";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import process from "node:process";
import { tmpdir } from "node:os";
import { write } from "bun";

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

test("missingFromNotes refuses output that names no object", () => {
  expect(missingFromNotes("", ["IBT"], "t.a")).toEqual(["t.a: llvm-readobj read no object"]);
  expect(missingFromNotes("", [], "t.a")).toEqual(["t.a: llvm-readobj read no object"]);
});

const EXECUTABLE = 0o755;
const MARKED = ARCHIVE_NOTES.replace(
  "NoteSections [\n]",
  "NoteSections [\n  {\n    Property [\n      x86 feature: IBT, SHSTK\n    ]\n  }\n]",
);
const CALLS = "                 U __stack_chk_fail\n";
const CALLS_NOTHING = "                 U memcpy\n";

const stubDir = await mkdtemp(join(tmpdir(), "check-marks-"));
afterAll(async () => {
  await rm(stubDir, { force: true, recursive: true });
});

/** A program that prints `printed`, whatever it is given, as stand-in for an LLVM tool. */
const printing = async (name: string, printed: string): Promise<string> => {
  const text = join(stubDir, `${name}.txt`);
  const program = join(stubDir, name);
  await write(text, printed);
  await write(program, `#!/bin/sh\ncat '${text}'\n`);
  await chmod(program, EXECUTABLE);
  return program;
};

/** What `checkMarks` refuses for one x64 archive, given what the tools print for it. */
const refusalOf = async (notes: string, symbols: string): Promise<string> => {
  const tools = {
    nm: await printing(`nm-${String(symbols.length)}`, symbols),
    readobj: await printing(`readobj-${String(notes.length)}`, notes),
  };
  try {
    await checkMarks(
      { archives: ["t.a"], objects: [] },
      { archives: ["IBT", "SHSTK"], objects: [] },
      tools,
    );
  } catch (error) {
    expect(error).toBeInstanceOf(RefusalError);
    return String(error);
  }
  return "";
};

describe.skipIf(process.platform === "win32")("checkMarks", () => {
  test("accepts an archive whose objects are marked and call the stack protector", async () => {
    expect(await refusalOf(MARKED, CALLS)).toBe("");
  });

  test("refuses an archive of which no object calls __stack_chk_fail", async () => {
    expect(await refusalOf(MARKED, CALLS_NOTHING)).toContain(
      "t.a: no object calls __stack_chk_fail",
    );
  });

  test("refuses an archive with an object that lacks the marks", async () => {
    expect(await refusalOf(ARCHIVE_NOTES, CALLS)).toContain("t.a(b.o): IBT, SHSTK");
  });

  test("refuses an archive of which llvm-readobj read no object", async () => {
    expect(await refusalOf("", CALLS)).toContain("t.a: llvm-readobj read no object");
  });
});
