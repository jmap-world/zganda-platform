// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readPins } from "../src/pins";
import { CryptoHasher, file } from "bun";
import {
  KEYS_FILE,
  assetsOfPlatforms,
  dearmor,
  platformsToVerify,
  releaseAssets,
  verifyBundles,
  verifyReleases,
} from "../src/llvm-signatures";
import { afterAll, describe, expect, test } from "bun:test";
import { cachedRelease, freshDir, removeAll, withStubs } from "./release-stubs";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import process from "node:process";

const dirs: string[] = [];
afterAll(async () => {
  await removeAll(dirs);
});

const PINS = await readPins("pins", { forBuild: true });
const found = PINS.find((entry) => entry.name === "llvm");
if (!found) {
  throw new Error("pins/ has no llvm component");
}
const LLVM: Component = found;

/** The sha256 of `gpg --dearmor < pins/keys/llvm-release-keys.asc`. */
const DEARMORED_SHA256 = "8c00e9c6d0f747736e83b5ee4b86349c7167d3d6cba88d41a6560c93d7b0dd1b";
const PASS = 0;
const FAIL = 1;
const TRIES = 2;
const ONCE = 1;
/** Waits for nothing: these tests are about what is refused, not about how long it waits. */
const noWait = async (): Promise<void> => {
  await Promise.resolve();
};
const QUICK = { sleep: noWait, tries: TRIES };

/** What a promise rejects with; fails the test when it resolves. */
const rejection = async (promise: Readonly<Promise<unknown>>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
};

/** A fresh cache holding the stand-in release, and the component that names it. */
const cached = async (): Promise<{ cache: string; release: Component }> => {
  const root = await freshDir("llvm-signatures-");
  dirs.push(root);
  const cache = join(root, "cache");
  return { cache, release: await cachedRelease(LLVM, cache) };
};

test("dearmor gives the binary keyring gpg gives", async () => {
  const keyring = dearmor(await file(KEYS_FILE).text());
  expect(new CryptoHasher("sha256").update(keyring).digest("hex")).toBe(DEARMORED_SHA256);
});

test("dearmor refuses text without a key block", () => {
  expect(() => dearmor("no keys here\n")).toThrow("no armoured public key block");
});

test("Linux unpacks its archive and the source, the others their archive", () => {
  expect(releaseAssets("linux-arm64")).toEqual(["linux-arm64", "source"]);
  expect(releaseAssets("macos-arm64")).toEqual(["macos-arm64"]);
  expect(releaseAssets("windows-x64")).toEqual(["windows-x64"]);
});

test("the files of several platforms are named once each", () => {
  expect(assetsOfPlatforms(["linux-x64", "linux-arm64", "windows-x64"])).toEqual([
    "linux-arm64",
    "linux-x64",
    "source",
    "windows-x64",
  ]);
});

test("the platforms to verify are the toolchain entries built in this run", () => {
  const entries = [
    { build: true, key: "linux-x64" },
    { build: false, key: "macos-arm64" },
    { build: true, key: "windows-arm64" },
  ];
  expect(platformsToVerify(entries, "t.json")).toEqual(["linux-x64", "windows-arm64"]);
});

test("an entry without a platform key or a build flag is refused", () => {
  expect(() => platformsToVerify([{ build: true, key: "linux-x86" }], "t.json")).toThrow(
    RefusalError,
  );
  expect(() => platformsToVerify([{ key: "linux-x64" }], "t.json")).toThrow(RefusalError);
  expect(() => platformsToVerify({}, "t.json")).toThrow(RefusalError);
});

describe.skipIf(process.platform === "win32")("the signature checks", () => {
  test("a bad Sigstore bundle is a refusal", async () => {
    const { cache, release } = await cached();
    await withStubs({ gh: FAIL, gpgv: PASS }, async () => {
      const error = await rejection(verifyBundles(release, "macos-arm64", cache));
      expect(error).toBeInstanceOf(RefusalError);
      expect(String(error)).toContain("Sigstore bundle");
    });
  });

  test("a good Sigstore bundle passes", async () => {
    const { cache, release } = await cached();
    await withStubs({ gh: PASS, gpgv: FAIL }, async () => {
      await verifyBundles(release, "macos-arm64", cache);
    });
  });
});

describe.skipIf(process.platform === "win32")("the check of every file", () => {
  test("a bad OpenPGP signature is a refusal in the check of every file", async () => {
    const { cache, release } = await cached();
    await withStubs({ gh: PASS, gpgv: FAIL }, async () => {
      const paths = { cache, repoRoot: ".", scratch: join(cache, "keys") };
      const error = await rejection(verifyReleases(release, ["macos-arm64"], paths));
      expect(error).toBeInstanceOf(RefusalError);
      expect(String(error)).toContain("OpenPGP signature");
    });
  });

  test("a bad bundle is a refusal in the check of every file too", async () => {
    const { cache, release } = await cached();
    await withStubs({ gh: FAIL, gpgv: PASS }, async () => {
      const paths = { cache, repoRoot: ".", retry: QUICK, scratch: join(cache, "keys") };
      const error = await rejection(verifyReleases(release, ["macos-arm64"], paths));
      expect(error).toBeInstanceOf(RefusalError);
      expect(String(error)).toContain("Sigstore bundle");
    });
  });

  test("the check of every file deletes each once both signatures pass", async () => {
    const { cache, release } = await cached();
    await withStubs({ gh: PASS, gpgv: PASS }, async () => {
      const paths = { cache, repoRoot: ".", scratch: join(cache, "keys") };
      const checked = await verifyReleases(release, ["macos-arm64"], paths);
      expect(checked).toEqual(["macos-arm64: https://example.invalid/macos-arm64.tar"]);
    });
    const archive = join(cache, `llvm-${LLVM.version}-macos-arm64-macos-arm64.tar`);
    const left = await Promise.all(
      [archive, `${archive}.jsonl`, `${archive}.sig`].map(async (path) => {
        const exists = await file(path).exists();
        return exists;
      }),
    );
    expect(left).toEqual([false, false, false]);
  });
});

describe.skipIf(process.platform === "win32")("the retries of the check of every file", () => {
  test("a bundle check that fails is tried again before the release is refused", async () => {
    const { cache, release } = await cached();
    const waits: number[] = [];
    const recorded = async (ms: number): Promise<void> => {
      waits.push(ms);
      await Promise.resolve();
    };
    const retry = { sleep: recorded, tries: TRIES };
    await withStubs({ gh: FAIL, gpgv: PASS }, async () => {
      const paths = { cache, repoRoot: ".", retry, scratch: join(cache, "keys") };
      await rejection(verifyReleases(release, ["macos-arm64"], paths));
    });
    expect(waits).toHaveLength(TRIES - ONCE);
  });
});
