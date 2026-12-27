// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run } from "../src/lib";
import { checkLlvm, llvmOfRustc } from "../src/checks/llvm";
import { expect, test } from "bun:test";
import { isTable, readTable } from "../src/toml-table";
import { join } from "node:path/posix";
import { readPins } from "../src/pins";

const ROOT = join(import.meta.dir, "..");
/** Starting mise and rustc takes longer than a test's usual limit on a busy runner. */
const RUSTC_LIMIT_MS = 60_000;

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

/** The Rust version that mise.toml pins. */
const pinnedRust = async (): Promise<string> => {
  const { tools } = await readTable(join(ROOT, "mise.toml"));
  if (!isTable(tools) || !isTable(tools["rust"]) || typeof tools["rust"]["version"] !== "string") {
    throw new Error("mise.toml must pin rust as a table with a version");
  }
  return tools["rust"]["version"];
};

/** The LLVM version that pins/toolchain.toml pins. */
const pinnedLlvm = async (): Promise<string> => {
  const pins = await readPins(join(ROOT, "pins"), { forBuild: false });
  const llvm = pins.find(({ name }) => name === "llvm");
  if (!llvm) {
    throw new Error("pins/toolchain.toml must pin llvm");
  }
  return llvm.version;
};

/**
 * The smoke builds on macOS make the same check, but only after a merge. Here a Rust update fails
 * on its own pull request until the platform's LLVM has caught up. mise starts the rustc, so that
 * it is the pinned one and not another on PATH, and its release is compared to be sure.
 */
test(
  "the LLVM of the Rust that mise.toml pins is no newer than the platform's",
  async () => {
    const [verbose, rust, platform] = await Promise.all([
      run(["mise", "exec", "--", "rustc", "-vV"], { cwd: ROOT }),
      pinnedRust(),
      pinnedLlvm(),
    ]);
    expect(verbose.split(/\r?\n/u)).toContain(`release: ${rust}`);
    const rustc = llvmOfRustc(verbose);
    try {
      checkLlvm(rustc, platform);
    } catch (error) {
      throw new Error(
        `Rust ${rust} has to wait: its LLVM is ${rustc}, and pins/toolchain.toml pins LLVM ${platform}. This passes once that pin is LLVM ${rustc} or newer, which needs an LLVM release with every archive the toolchain downloads, macOS's included`,
        { cause: error },
      );
    }
  },
  RUSTC_LIMIT_MS,
);
