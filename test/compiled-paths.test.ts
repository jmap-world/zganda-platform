// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { COMPILE_TIMEOUT, hostToolchain, sysroot } from "./host-toolchain";
import { afterAll, expect, test } from "bun:test";
import { findCompiledPaths, sectionsToSearch, stringsOf } from "../src/checks/compiled-paths";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { READOBJ } from "./readobj-support";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { run } from "../src/lib";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "compiled-paths-test-"));
const root = await realpath(made);
const toolchain = await hostToolchain();
const sysrootOptions = await sysroot();

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

const WINDOWS = process.platform === "win32";
const TERMINATOR = 0;
/** The program's path in the prefix, with Windows' suffix. */
const SUFFIXES: Readonly<Partial<Record<string, string>>> = { win32: ".exe" };
const PROGRAM = `bin/demo${SUFFIXES[process.platform] ?? ""}`;

/** The commands that compile the source to an object with debug information, and link it. */
const commandsFor = (source: string, object: string, program: string): string[][] => {
  if (WINDOWS) {
    return [
      [toolchain.cc, "/nologo", "/Z7", "/c", source, `/Fo${object}`],
      [toolchain.cc, "/nologo", object, `/Fe${program}`],
    ];
  }
  return [
    [toolchain.cc, "-g", ...sysrootOptions, "-c", source, "-o", object],
    [toolchain.cc, ...sysrootOptions, object, "-o", program],
  ];
};

/**
 * A prefix holding the program, compiled with debug information from a source in the prefix, so
 * that on ELF and Mach-O the debug information names the prefix whatever the strings hold.
 */
const programIn = async (body: string, declarations = ""): Promise<string> => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  const source = join(prefix, "demo.c");
  await file(source).write(
    `#include <stdio.h>\n${declarations}\nint main(void) {\n${body}\n  return 0;\n}\n`,
  );
  await mkdir(join(prefix, "bin"));
  const [compile = [], link = []] = commandsFor(
    source,
    join(prefix, "demo.o"),
    join(prefix, PROGRAM),
  );
  await run(compile, { cwd: prefix });
  await run(link, { cwd: prefix });
  return prefix;
};

test("the sections searched leave out ELF's symbol table, but not its dynamic symbols", () => {
  const printed = [
    "    Name: .dynstr (17)",
    "    Name: .rodata (27)",
    "    Name: .comment (40)",
    "    Name: .symtab (49)",
    "    Name: .strtab (57)",
    "    Name: .strtab.extra (65)",
  ].join("\n");
  expect(sectionsToSearch(printed)).toEqual([".dynstr", ".rodata", ".comment", ".strtab.extra"]);
});

test("the sections searched leave out DWARF's, on ELF and on Mach-O", () => {
  const printed = [
    "    Name: .rodata (27)",
    "    Name: .debug_info (101)",
    "    Name: .zdebug_str (130)",
    "    Name: __cstring (5F 5F 63)",
    "    Name: __debug_line (5F 5F 64)",
    "    Name: __apple_names (5F 5F 61)",
    "    Name: __cstring (5F 5F 63)",
  ].join("\n");
  expect(sectionsToSearch(printed)).toEqual([".rodata", "__cstring"]);
});

test("only the dumped strings are read, not the header that names the file", () => {
  const printed =
    "\nFile: /build/prefix/bin/demo\nString dump of section '.rodata':\n[     4] hello\n";
  expect(stringsOf(printed)).toEqual(["hello"]);
});

test(
  "a program that holds the prefix in its strings is reported",
  async () => {
    // Forward slashes, so that a Windows path is no C escape sequence.
    const planted = root.replaceAll("\\", "/");
    const prefix = await programIn(`  puts("${planted}/share/locale");`);
    const found = await findCompiledPaths(prefix, [PROGRAM], {
      needles: [planted],
      readobj: READOBJ,
    });
    expect(found).toEqual([{ file: PROGRAM, needle: `${planted}/share/locale` }]);
  },
  COMPILE_TIMEOUT,
);

test(
  "a program that holds the prefix as UTF-16LE in loaded data is reported",
  async () => {
    const planted = `${root.replaceAll("\\", "/")}/share/locale`;
    // The code units of the path and its terminating zero, as Qt's QStringLiteral stores them.
    const units = Array.from(
      { length: planted.length },
      (_unit, index) => planted.codePointAt(index) ?? TERMINATOR,
    );
    const prefix = await programIn(
      String.raw`  printf("%p\n", (const void *)path);`,
      `static const unsigned short path[] = { ${[...units, TERMINATOR].join(", ")} };`,
    );
    const found = await findCompiledPaths(prefix, [PROGRAM], {
      needles: [planted],
      readobj: READOBJ,
    });
    expect(found).toEqual([{ file: PROGRAM, needle: planted }]);
  },
  COMPILE_TIMEOUT,
);

// MSVC has no inline assembly for x64 or arm64, and a PE program has no symbol table section.
test.skipIf(WINDOWS)(
  "a path in the symbol table passes, while a path in loaded data is refused",
  async () => {
    const planted = root.replaceAll("\\", "/");
    const loaded = `${planted}/share/locale`;
    const symbol = `${planted}/symbol-only`;
    // A label of its own in the code section, which the linker keeps as a local symbol.
    const prefix = await programIn(
      `  puts("${loaded}");`,
      `__asm__(".text\\n\\"${symbol}\\":\\n");`,
    );
    expect(await file(join(prefix, PROGRAM)).text()).toContain(symbol);
    const found = await findCompiledPaths(prefix, [PROGRAM], {
      needles: [planted],
      readobj: READOBJ,
    });
    expect(found).toEqual([{ file: PROGRAM, needle: loaded }]);
  },
  COMPILE_TIMEOUT,
);

// A PE program keeps its debug information in a separate PDB file.
test.skipIf(WINDOWS)(
  "a program that names the prefix only in its debug information passes",
  async () => {
    const prefix = await programIn('  puts("hello");');
    const bytes = await file(join(prefix, PROGRAM)).text();
    expect(bytes).toContain(root);
    const found = await findCompiledPaths(prefix, [PROGRAM], {
      needles: [root],
      readobj: READOBJ,
    });
    expect(found).toEqual([]);
  },
  COMPILE_TIMEOUT,
);
