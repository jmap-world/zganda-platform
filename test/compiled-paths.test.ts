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

/**
 * A prefix holding `bin/demo`, compiled with debug information from a source in the prefix, so
 * that the debug information names the prefix whatever the program's strings hold.
 */
const programIn = async (body: string): Promise<string> => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  const source = join(prefix, "demo.c");
  await file(source).write(`#include <stdio.h>\nint main(void) {\n${body}\n  return 0;\n}\n`);
  const object = join(prefix, "demo.o");
  await mkdir(join(prefix, "bin"));
  await run([toolchain.cc, "-g", ...sysroot(), "-c", source, "-o", object], { cwd: prefix });
  await run([toolchain.cc, ...sysroot(), object, "-o", join(prefix, "bin", "demo")], {
    cwd: prefix,
  });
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
  const prefix = await programIn(`  puts("${root}/share/locale");`);
  const found = await findCompiledPaths(prefix, ["bin/demo"], {
    needles: [root],
    readobj: READOBJ,
  });
  expect(found).toEqual([{ file: "bin/demo", needle: root }]);
});

test("a program that names the prefix only in its debug information passes", async () => {
  const prefix = await programIn('  puts("hello");');
  const bytes = await file(join(prefix, "bin", "demo")).text();
  expect(bytes).toContain(root);
  const found = await findCompiledPaths(prefix, ["bin/demo"], {
    needles: [root],
    readobj: READOBJ,
  });
  expect(found).toEqual([]);
});
