// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type AssetKey, type Component, sourceOf } from "./pins";
import { PLATFORMS, type PlatformId } from "./platform";
import { RefusalError, eachInOrder, run } from "./lib";
import { download, fetchSource } from "./fetch";
import { file, write } from "bun";
import { mkdir, rename } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { join } from "node:path/posix";

/**
 * The two signatures of every LLVM release file: a detached OpenPGP signature, `<url>.sig`, made
 * with a key of the release managers, and a Sigstore bundle, `<url>.jsonl`, made by the release
 * workflow on GitHub. The sha256 pins already fix each file; the signatures show that the pinned
 * files are the ones the LLVM project released. Each platform checks the bundles of the files it
 * unpacks with `gh attestation verify`. The OpenPGP signatures are checked with `gpgv`, which is
 * installed only in the Linux container, so one Linux job checks the signature of every file of
 * the release, those of the other platforms included.
 */

/** The platform whose toolchain job checks the OpenPGP signature of every file of the release. */
export const SIGNATURE_CHECKER: PlatformId = "linux-x64";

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
const ALL_KEYS: readonly AssetKey[] = [
  "source",
  ...Object.values(PLATFORMS).map((platform) => platform.id),
];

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

/** The files whose OpenPGP signature a platform's toolchain build checks. */
export const signedAssets = (platform: PlatformId): readonly AssetKey[] => {
  if (platform === SIGNATURE_CHECKER) {
    return ALL_KEYS;
  }
  return [];
};

/** Downloads `<url><suffix>` beside the cached file, once. */
const fetchBeside = async (url: string, archive: string, suffix: string): Promise<string> => {
  const path = `${archive}${suffix}`;
  if (!(await file(path).exists())) {
    await download(`${url}${suffix}`, `${path}.part`);
    await rename(`${path}.part`, path);
  }
  return path;
};

/**
 * Downloads into the cache every file of the release a platform's toolchain build needs, each
 * checked against its pin, with the bundles and signatures it checks, and returns their paths.
 */
export const fetchRelease = async (
  llvm: Component,
  platform: PlatformId,
  cache: string,
): Promise<string[]> => {
  const fetched: string[] = [];
  const bundled = releaseAssets(platform);
  const keys = [...new Set([...bundled, ...signedAssets(platform)])];
  await eachInOrder(
    keys.map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      const archive = await fetchSource(llvm, key, cache);
      const { url } = sourceOf(llvm, key);
      fetched.push(archive);
      if (bundled.includes(key)) {
        fetched.push(await fetchBeside(url, archive, BUNDLE_SUFFIX));
      }
      if (signedAssets(platform).includes(key)) {
        fetched.push(await fetchBeside(url, archive, SIGNATURE_SUFFIX));
      }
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

/** Where `verifyRelease` reads the files and keys, and writes the binary keyring. */
export interface VerifyPaths {
  readonly cache: string;
  readonly repoRoot: string;
  readonly scratch: string;
}

/** The workflow that signs a file: the source and the binaries have one each. */
const signerOf = (key: AssetKey): string => {
  if (key === "source") {
    return SIGNER.source;
  }
  return SIGNER.binaries;
};

/** Checks a file's Sigstore bundle: made by LLVM's release workflow for this very file. */
const verifyBundle = async (archive: string, key: AssetKey): Promise<void> => {
  const signer = signerOf(key);
  await run([
    "gh",
    "attestation",
    "verify",
    archive,
    "--repo",
    LLVM_REPOSITORY,
    "--bundle",
    `${archive}${BUNDLE_SUFFIX}`,
    "--signer-workflow",
    signer,
  ]).catch((error: unknown) => {
    throw new RefusalError(
      `${archive} does not match its Sigstore bundle from ${signer}: do not use this release`,
      { cause: error },
    );
  });
};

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
 * Refuses the release unless the Sigstore bundle of every file the platform unpacks, and the
 * OpenPGP signature of every file the platform checks, are good. The files must be in the cache.
 */
export const verifyRelease = async (
  llvm: Component,
  platform: PlatformId,
  paths: VerifyPaths,
): Promise<void> => {
  await eachInOrder(
    releaseAssets(platform).map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      await verifyBundle(await fetchSource(llvm, key, paths.cache), key);
    },
  );
  const signed = signedAssets(platform);
  if (signed.length === NONE) {
    return;
  }
  await mkdir(paths.scratch, { recursive: true });
  const keyring = join(paths.scratch, "llvm-release-keys.gpg");
  const armored = await file(join(paths.repoRoot, KEYS_FILE)).text();
  await write(keyring, dearmor(armored));
  await eachInOrder(
    signed.map((key) => ({ key })),
    async ({ key }: Readonly<{ key: AssetKey }>) => {
      await verifySignature(await fetchSource(llvm, key, paths.cache), keyring);
    },
  );
};
