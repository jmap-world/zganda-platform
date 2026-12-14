// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { CryptoHasher, write } from "bun";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import type { Component } from "../src/pins";
import { join } from "node:path/posix";
import path from "node:path";
import process from "node:process";
import { tmpdir } from "node:os";

/**
 * Stand-ins for LLVM's release in the tests: an LLVM component whose archives are small files
 * already in a cache, and programs named `gh` and `gpgv` put first on PATH, each exiting with
 * the code a test chooses.
 */

const EXECUTABLE = 0o755;

/** A fresh directory under the system's temporary directory. */
export const freshDir = async (prefix: string): Promise<string> => {
  const made = await mkdtemp(join(tmpdir(), prefix));
  return made;
};

/** Removes directories, as an `afterAll` does. */
export const removeAll = async (dirs: readonly string[]): Promise<void> => {
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { force: true, recursive: true });
    }),
  );
};

const sha256Of = (text: string): string => new CryptoHasher("sha256").update(text).digest("hex");

/**
 * An LLVM component like the pinned one whose macOS archive and source are the short texts
 * given, written into `cache` under the names `fetchSource` gives them, with a bundle and a
 * signature beside each, so that nothing is downloaded.
 */
export const cachedRelease = async (llvm: Component, cache: string): Promise<Component> => {
  const texts = { "macos-arm64": "macos archive\n", source: "source archive\n" } as const;
  const assets = Object.fromEntries(
    Object.entries(texts).map(([key, text]: readonly [string, string]) => [
      key,
      { sha256: sha256Of(text), url: `https://example.invalid/${key}.tar` },
    ]),
  );
  const { build, layers, license, name, options, optionsBy, patches, producer, purl, version } =
    llvm;
  const release: Component = {
    assets,
    build,
    layers,
    license,
    name,
    options,
    optionsBy,
    patches,
    producer,
    purl,
    version,
  };
  await mkdir(cache, { recursive: true });
  await Promise.all(
    Object.entries(texts).map(async ([key, text]: readonly [string, string]) => {
      const archive = join(cache, `${llvm.name}-${llvm.version}-${key}-${key}.tar`);
      await write(archive, text);
      await write(`${archive}.jsonl`, "{}\n");
      await write(`${archive}.sig`, "signature\n");
    }),
  );
  return release;
};

/** The exit code each stand-in program exits with. */
export interface StubCodes {
  readonly gh: number;
  readonly gpgv: number;
}

/**
 * Runs `body` with `gh` and `gpgv` stand-ins first on PATH, then puts PATH back. The stand-ins
 * are shell scripts, so the tests that use them do not run on Windows.
 */
export const withStubs = async (codes: StubCodes, body: () => Promise<void>): Promise<void> => {
  const bin = await freshDir("release-stubs-");
  await Promise.all(
    Object.entries(codes).map(async ([name, code]: readonly [string, number]) => {
      const program = join(bin, name);
      await write(program, `#!/bin/sh\nexit ${String(code)}\n`);
      await chmod(program, EXECUTABLE);
    }),
  );
  const { PATH: before = "" } = process.env;
  process.env["PATH"] = `${bin}${path.delimiter}${before}`;
  try {
    await body();
  } finally {
    process.env["PATH"] = before;
    await rm(bin, { force: true, recursive: true });
  }
};
