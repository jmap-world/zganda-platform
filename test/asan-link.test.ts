// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { COMPILE_TIMEOUT, hostToolchain, sysroot } from "./host-toolchain";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { VARIANTS } from "../src/platform";
import { file } from "bun";
import { flagsFor } from "../src/flags";
import { join } from "node:path/posix";
import process from "node:process";
import { run } from "../src/lib";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "asan-link-test-"));
const root = await realpath(made);
const toolchain = await hostToolchain();
const sysrootOptions = await sysroot();

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A program with a comparison and a checked access, which coverage and ASan instrument. */
const SOURCE = `#include <cstdio>
#include <vector>
int main(int argc, char **) {
  std::vector<int> values(4);
  values[1] = argc;
  if (values[1] == 7) {
    std::puts("seven");
  }
  std::puts("ran");
  return values[1] - 1;
}
`;

const isSanitizer = (flag: string): boolean => flag.startsWith("-fsanitize");

/**
 * The sanitizer flags of an ASan variant, compile and link. The rest of its flags name the
 * toolchain layer's linker and libc++, which the host need not have.
 */
const asanFlags = (): { compile: string[]; link: string[] } => {
  const variant = VARIANTS.find((each) => each.kind === "asan");
  if (!variant) {
    throw new Error("VARIANTS has no AddressSanitizer variant");
  }
  const flags = flagsFor(variant, toolchain, { buildRoot: root, epoch: 0 });
  return {
    compile: flags.cxxflags.filter((flag) => isSanitizer(flag)),
    link: flags.ldflags.filter((flag) => isSanitizer(flag)),
  };
};

/** Compiles the program with `options` into an object, and returns the object's path. */
const compiled = async (options: readonly string[]): Promise<string> => {
  const source = join(root, "program.cpp");
  const object = join(root, "program.o");
  await file(source).write(SOURCE);
  await run([toolchain.cxx, ...sysrootOptions, "-O1", ...options, "-c", source, "-o", object]);
  return object;
};

/** Links the object with `options` into a program, runs it and returns what it printed. */
const linkedAndRun = async (object: string, options: readonly string[]): Promise<string> => {
  const program = join(root, "program");
  await run([toolchain.cxx, ...sysrootOptions, ...options, object, "-o", program]);
  const printed = await run([program]);
  return printed;
};

// Only clang's sanitizers have an ASan variant; MSVC has none here.
test.skipIf(process.platform === "win32")(
  "a program built with the ASan variant's sanitizer flags links and runs without libFuzzer",
  async () => {
    const { compile, link } = asanFlags();
    expect(compile).toContain("-fsanitize=fuzzer-no-link");
    expect(link.filter((flag) => flag.includes("fuzzer"))).toEqual([]);
    const object = await compiled(compile);
    // The coverage callbacks the object calls, which the sanitizer runtime defines as weak.
    expect(await run([toolchain.nm, object])).toContain("__sanitizer_cov_trace_");
    expect(await linkedAndRun(object, link)).toBe("ran\n");
  },
  COMPILE_TIMEOUT,
);
