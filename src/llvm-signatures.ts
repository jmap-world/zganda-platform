// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type AssetKey, type Component, sourceOf } from "./pins";
import { PLATFORMS, type PlatformId } from "./platform";
import { RefusalError, eachInOrder, run } from "./lib";
import { type RetryOptions, runRetrying } from "./retry";
import { file, write } from "bun";
import { mkdir, rename, rm } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { download } from "./download";
import { fetchSource } from "./fetch";
import { isTable } from "./toml-table";
import { join } from "node:path/posix";

/**
 * The two signatures of every LLVM release file: a detached OpenPGP signature, `<url>.sig`, made
 * with a key of the release managers, and a Sigstore bundle, `<url>.jsonl`, made by the release
 * workflow on GitHub. The sha256 pins already fix each file; the signatures show that the pinned
 * files are the ones the LLVM project released. One job checks both signatures of every file
 * the run's toolchain builds unpack, before any of them starts: `gpgv` is installed only in the
 * Linux container. Each toolchain build then checks the sha256 and the Sigstore bundle of its own
 * files again, before anything reads them.
 */

/** The release keys, which Renovate does not move: a new key is added by hand. */
export const KEYS_FILE = "pins/keys/llvm-release-keys.asc";

const LLVM_REPOSITORY = "llvm/llvm-project";
const WORKFLOWS = `${LLVM_REPOSITORY}/.github/workflows`;

/** The workflow of the LLVM repository that signs each kind of file, as its certificate names it. */
const SIGNER: Readonly<Record<"binaries" | "source", string>> = {
  binaries: `${WORKFLOWS}/release-binaries.yml`,
  source: `${WORKFLOWS}/release-sources.yml`,
};

const SIGNATURE_SUFFIX = ".sig";
const BUNDLE_SUFFIX = ".jsonl";

const ARMOR_BEGIN = "-----BEGIN PGP PUBLIC KEY BLOCK-----";
const ARMOR_END = "-----END PGP PUBLIC KEY BLOCK-----";
const ARMOR_CHECKSUM = "=";
const NOT_FOUND = -1;
const NEXT = 1;
const LINE_BREAK = /\r?\n/u;
const NONE = 0;

/**
 * The files a platform's toolchain build unpacks: its own archive, and on Linux the source too,
 * from which the C++ runtime and the C start objects are built.
 */
export const releaseAssets = (platform: PlatformId): AssetKey[] => {
  if (PLATFORMS[platform].os === "linux") {
    return [platform, "source"];
  }
  return [platform];
};

/** The files the toolchain builds of some platforms unpack, each once, in a fixed order. */
export const assetsOfPlatforms = (platforms: readonly PlatformId[]): AssetKey[] =>
  [...new Set(platforms.flatMap((platform) => releaseAssets(platform)))].toSorted();

/**
 * The platforms whose toolchain is built in this run, from the plan's toolchain entries: those
 * with `build` true. An entry that is not one of the plan's is refused.
 */
export const platformsToVerify = (entries: unknown, where: string): PlatformId[] => {
  if (!Array.isArray(entries)) {
    throw new RefusalError(`${where} must hold the plan's toolchain entries: a list`);
  }
  return entries.flatMap((entry: unknown) => {
    const platform = Object.values(PLATFORMS).find(
      (candidate) => isTable(entry) && candidate.id === entry["key"],
    );
    if (!platform || !isTable(entry) || typeof entry["build"] !== "boolean") {
      throw new RefusalError(
        `${where}: each toolchain entry needs a platform \`key\` and \`build\``,
      );
    }
    if (!entry["build"]) {
      return [];
    }
    return [platform.id];
  });
};

/** `fetchBeside` with retries of its own. */
export const fetchBesideWith =
  (retry: Readonly<RetryOptions>) =>
  async (url: string, archive: string, suffix: string): Promise<string> => {
    const path = `${archive}${suffix}`;
    if (await file(path).exists()) {
      return path;
    }
    const part = `${path}.part`;
    try {
      await download(`${url}${suffix}`, part, retry);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    await rename(part, path);
    return path;
  };

/**
 * Downloads `<url><suffix>` beside the cached file, once. The download goes to a `.part` file,
 * removed if the download fails, so that a later run never takes half a file for a signature.
 */
export const fetchBeside = fetchBesideWith({});

/**
 * Downloads into the cache every file of the release a platform's toolchain build unpacks, each
 * checked against its pin, with its Sigstore bundle, and returns their paths.
 */
export const fetchRelease = async (
  llvm: Component,
  platform: PlatformId,
  cache: string,
): Promise<string[]> => {
  const fetched: string[] = [];
  await eachInOrder(
    releaseAssets(platform).map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      const archive = await fetchSource(llvm, key, cache);
      fetched.push(archive, await fetchBeside(sourceOf(llvm, key).url, archive, BUNDLE_SUFFIX));
    },
  );
  return fetched;
};

/**
 * The base64 text of one armoured block's body: the lines after the blank line that ends its
 * headers (RFC 4880, section 6.2), without the checksum line.
 */
const bodyOf = (block: readonly string[]): string => {
  const blank = block.indexOf("");
  if (blank === NOT_FOUND) {
    throw new RefusalError(
      "an armoured key block in the keys file has no blank line after its headers",
    );
  }
  return block
    .slice(blank)
    .filter((line) => line !== "" && !line.startsWith(ARMOR_CHECKSUM))
    .join("");
};

/** The bodies of the armoured key blocks in `lines` from `from` on, in order. */
const blocksOf = (lines: readonly string[], from: number): string[] => {
  const begin = lines.indexOf(ARMOR_BEGIN, from);
  if (begin === NOT_FOUND) {
    return [];
  }
  const end = lines.indexOf(ARMOR_END, begin);
  if (end === NOT_FOUND) {
    throw new RefusalError("the keys file has an armoured key block without its end line");
  }
  return [bodyOf(lines.slice(begin + NEXT, end)), ...blocksOf(lines, end)];
};

/**
 * The binary OpenPGP packets of every ASCII-armoured public key block in `armored`, one after
 * another: `gpgv` reads only a binary keyring.
 */
export const dearmor = (armored: string): Uint8Array => {
  const blocks = blocksOf(
    armored.split(LINE_BREAK).map((line) => line.trim()),
    NONE,
  );
  if (blocks.length === NONE) {
    throw new RefusalError("the keys file holds no armoured public key block");
  }
  return Buffer.concat(blocks.map((block) => Buffer.from(block, "base64")));
};

/** Where the release's files are cached, and where the keys are read and the keyring written. */
export interface VerifyPaths {
  readonly cache: string;
  readonly repoRoot: string;
  readonly scratch: string;
  /** How each bundle check is tried again; the defaults of `retrying` when absent. */
  readonly retry?: Readonly<RetryOptions>;
}

/** The workflow that signs a file: the source and the binaries have one each. */
const signerOf = (key: AssetKey): string => {
  if (key === "source") {
    return SIGNER.source;
  }
  return SIGNER.binaries;
};

/**
 * Checks a file's Sigstore bundle: made by LLVM's release workflow for this very file. gh reads
 * Sigstore's trusted root over the network and exits with an error both when that fails and when
 * the bundle does not verify, so every failure is tried again before the file is refused.
 */
const verifyBundle = async (
  archive: string,
  key: AssetKey,
  retry: Readonly<RetryOptions> = {},
): Promise<void> => {
  const signer = signerOf(key);
  const bundle = `${archive}${BUNDLE_SUFFIX}`;
  const cmd = ["gh", "attestation", "verify", archive, "--repo", LLVM_REPOSITORY];
  await runRetrying(
    `checking ${bundle}`,
    [...cmd, "--bundle", bundle, "--signer-workflow", signer],
    {
      retry,
    },
  ).catch((error: unknown) => {
    throw new RefusalError(
      `${archive} does not match its Sigstore bundle from ${signer}: do not use this release`,
      { cause: error },
    );
  });
};

/** A toolchain job checks its bundles once: `verify-llvm` checked them, trying again, before. */
const CHECKED_BEFORE: Readonly<RetryOptions> = { tries: 1 };

/** Checks a file's OpenPGP signature against the binary keyring. */
const verifySignature = async (archive: string, keyring: string): Promise<void> => {
  await run(["gpgv", "--keyring", keyring, `${archive}${SIGNATURE_SUFFIX}`, archive]).catch(
    (error: unknown) => {
      throw new RefusalError(
        `${archive} has no good OpenPGP signature from a key in ${KEYS_FILE}: do not use this release`,
        { cause: error },
      );
    },
  );
};

/**
 * Refuses the files a platform's toolchain build unpacks unless each matches its pin and its
 * Sigstore bundle. A file or bundle not yet in the cache is downloaded first. This runs before
 * anything reads the files.
 */
export const verifyBundles = async (
  llvm: Component,
  platform: PlatformId,
  cache: string,
): Promise<void> => {
  await eachInOrder(
    releaseAssets(platform).map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      const archive = await fetchSource(llvm, key, cache);
      await fetchBeside(sourceOf(llvm, key).url, archive, BUNDLE_SUFFIX);
      await verifyBundle(archive, key, CHECKED_BEFORE);
    },
  );
};

/** Writes the binary keyring `gpgv` reads, from the armoured keys file, and returns its path. */
const writeKeyring = async (paths: VerifyPaths): Promise<string> => {
  await mkdir(paths.scratch, { recursive: true });
  const keyring = join(paths.scratch, "llvm-release-keys.gpg");
  const armored = await file(join(paths.repoRoot, KEYS_FILE)).text();
  await write(keyring, dearmor(armored));
  return keyring;
};

/**
 * Refuses the release unless every file the toolchain builds of `platforms` unpack matches its
 * pin, its Sigstore bundle and its OpenPGP signature. Each file is downloaded, checked and
 * deleted in turn, with its signatures, so that the cache never holds more than one: together
 * they are several gigabytes. Returns one line per file checked.
 */
export const verifyReleases = async (
  llvm: Component,
  platforms: readonly PlatformId[],
  paths: VerifyPaths,
): Promise<string[]> => {
  const keyring = await writeKeyring(paths);
  const checked: string[] = [];
  await eachInOrder(
    assetsOfPlatforms(platforms).map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      const archive = await fetchSource(llvm, key, paths.cache);
      const { url } = sourceOf(llvm, key);
      const signatures = [
        await fetchBeside(url, archive, BUNDLE_SUFFIX),
        await fetchBeside(url, archive, SIGNATURE_SUFFIX),
      ];
      await verifyBundle(archive, key, paths.retry);
      await verifySignature(archive, keyring);
      await Promise.all(
        [archive, ...signatures].map(async (path) => {
          await rm(path, { force: true });
        }),
      );
      checked.push(`${key}: ${url}`);
    },
  );
  return checked;
};
