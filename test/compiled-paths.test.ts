// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { afterAll, expect, test } from "bun:test";
import { findCompiledPaths, sectionsToSearch, stringsOf } from "../src/checks/compiled-paths";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { READOBJ } from "./readobj-support";
import { file } from "bun";
import { hostPlatform } from "../src/platform";
import { hostToolchain } from "./host-toolchain";
import { join } from "node:path/posix";
import process from "node:process";
import { run } from "../src/lib";
import { sdkOf } from "../src/host-checks";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "compiled-paths-test-"));
const root = await realpath(made);
const toolchain = await hostToolchain();
const { sdk } = await sdkOf(hostPlatform());

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** On macOS, Xcode's clang finds the SDK without help only when run through `xcrun`. */
const sysroot = (): string[] => {
  if (typeof sdk === "string") {
    return ["-isysroot", sdk];
  }
  return [];
};

const WINDOWS = process.platform === "win32";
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
    [toolchain.cc, "-g", ...sysroot(), "-c", source, "-o", object],
    [toolchain.cc, ...sysroot(), object, "-o", program],
  ];
};

/**
 * A prefix holding the program, compiled with debug information from a source in the prefix, so
 * that on ELF and Mach-O the debug information names the prefix whatever the strings hold.
 */
const programIn = async (body: string): Promise<string> => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  const source = join(prefix, "demo.c");
  await file(source).write(`#include <stdio.h>\nint main(void) {\n${body}\n  return 0;\n}\n`);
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

test("a program that holds the prefix in its strings is reported", async () => {
  // Forward slashes, so that a Windows path is no C escape sequence.
  const planted = root.replaceAll("\\", "/");
  const prefix = await programIn(`  puts("${planted}/share/locale");`);
  const found = await findCompiledPaths(prefix, [PROGRAM], {
    needles: [planted],
    readobj: READOBJ,
  });
  expect(found).toEqual([{ file: PROGRAM, needle: `${planted}/share/locale` }]);
});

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
);
