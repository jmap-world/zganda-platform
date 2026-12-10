// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run } from "../src/lib";
import { afterAll, expect, test } from "bun:test";
import { checkedFormsIn, findFortified, refuseFortified } from "../src/checks/fortified";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { file } from "bun";
import { hostPlatform } from "../src/platform";
import { hostToolchain } from "./host-toolchain";
import { join } from "node:path/posix";
import process from "node:process";
import { sdkOf } from "../src/host-checks";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "fortified-test-"));
const root = await realpath(made);
const toolchain = await hostToolchain();
const { sdk } = await sdkOf(hostPlatform());

/** On macOS, Xcode's clang finds the SDK without help only when run through `xcrun`. */
const sysroot = (): string[] => {
  if (typeof sdk === "string") {
    return ["-isysroot", sdk];
  }
  return [];
};

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A copy whose length the compiler cannot bound, so that fortification calls a checked form. */
const SOURCE = `#include <string.h>
void copy(char *to, const char *from, size_t length) {
  char buffer[16];
  memcpy(buffer, from, length);
  memcpy(to, buffer, sizeof buffer);
}
`;

/** An archive in a fresh prefix, of the source compiled with the given options. */
const archiveWith = async (options: readonly string[]): Promise<string> => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  const source = join(prefix, "copy.c");
  const object = join(prefix, "copy.o");
  await file(source).write(SOURCE);
  await run([toolchain.cc, "-O1", ...sysroot(), ...options, "-c", source, "-o", object]);
  await mkdir(join(prefix, "lib"));
  await run([toolchain.ar, "rcs", join(prefix, "lib", "libcopy.a"), object]);
  return prefix;
};

/** What the prefix held before the layer: the source and its object, which are not the layer's. */
const BEFORE: Readonly<Map<string, string>> = new Map([
  ["copy.c", ""],
  ["copy.o", ""],
]);

test("the checked forms are picked out of what llvm-nm prints, with Mach-O's extra underscore", () => {
  const printed = "\nlib.a(copy.o):\n__memcpy_chk\n___strcpy_chk\nmemcpy\n__stack_chk_fail\n";
  expect(checkedFormsIn(printed)).toEqual(["___strcpy_chk", "__memcpy_chk"]);
});

// MSVC has no _FORTIFY_SOURCE, and Windows no AddressSanitizer variant.
test.skipIf(process.platform === "win32")(
  "an archive compiled with _FORTIFY_SOURCE is refused, naming the file and the call",
  async () => {
    const prefix = await archiveWith(["-D_FORTIFY_SOURCE=2"]);
    const found = await findFortified(prefix, BEFORE, toolchain.nm);
    expect(found.map((entry) => entry.file)).toEqual(["lib/libcopy.a"]);
    expect(() => {
      refuseFortified("base", found);
    }).toThrow(RefusalError);
  },
);

test.skipIf(process.platform === "win32")(
  "an archive compiled with _FORTIFY_SOURCE off passes",
  async () => {
    // The macOS SDK fortifies an optimised build unless told not to.
    const prefix = await archiveWith(["-D_FORTIFY_SOURCE=0"]);
    expect(await findFortified(prefix, BEFORE, toolchain.nm)).toEqual([]);
  },
);
