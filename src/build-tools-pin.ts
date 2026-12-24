// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Fills `compiler` and `url` of the `[msvc]` table of pins/environment.toml, once an update of
 * its `version` has emptied them, from Microsoft's manifests of that Build Tools release:
 *
 * - `url`, the release's fixed-version bootstrapper, from the release's installer manifest in
 *   microsoft/winget-pkgs, which Microsoft keeps for every release;
 * - `compiler`, from the release's Visual Studio manifest, which the channel manifest names. Only
 *   the newest release of a channel is published there, so the version must be the channel's.
 *   The channel gives a sha256 and a size of the Visual Studio manifest that are not those of the
 *   file served, so it is not checked here; every Windows job checks the compiler it installs
 *   against `compiler`.
 *
 * `sha256` is emptied with them, for `bun src/pin-sums.ts pins` to fill from the bootstrapper
 * itself. A table whose `compiler` and `url` are set is left as it is.
 *
 * Usage: `bun src/build-tools-pin.ts [file]`, where the file defaults to pins/environment.toml.
 */

import { RefusalError, messageOf } from "./lib";
import { type Table, isTable, parseToml } from "./toml-table";
import { YAML, argv, write } from "bun";
import { fetching } from "./download";
import process from "node:process";
import { readFile } from "node:fs/promises";

const FILE_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const ONE = 1;

const WINGET_MANIFESTS =
  "https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/m/Microsoft/VisualStudio/BuildTools";
/** Microsoft's two download hosts, `download.visualstudio.microsoft.com` and `download.microsoft.com`. */
const BOOTSTRAPPER =
  /^https:\/\/download\.(?:visualstudio\.)?microsoft\.com\/\S+\/vs_BuildTools\.exe$/u;
const VS_MANIFEST = "Microsoft.VisualStudio.Manifests.VisualStudio";

/**
 * The packages of the default MSVC toolset that the Windows jobs' components install, one for
 * each runner's host and target. Their version is the compiler's product version, which the
 * release fixes.
 */
const TOOLSET_PACKAGES = [
  "Microsoft.VisualCpp.Tools.HostX64.TargetX64",
  "Microsoft.VisualCpp.Tools.HostARM64.TargetARM64",
] as const;

/**
 * The compiler's product version, `14.<minor>.<build>`, is the package version; `cl` prints its
 * file version, `19.<minor>.<build>`, with the same minor and build. A product version of another
 * major needs this mapping checked again against what `cl` prints.
 */
const PRODUCT_VERSION = /^14\.(?<minor>\d+)\.(?<build>\d+)$/u;
const COMPILER_MAJOR = "19";

/** A key of the `[msvc]` table: its line in the file, and its value. */
interface PinKey {
  readonly line: number;
  readonly value: string;
}

/** What the `[msvc]` table holds, and the line of each key that is filled. */
export interface PinLines {
  readonly version: string;
  readonly compiler: string;
  readonly url: string;
  readonly at: Readonly<Record<"compiler" | "url" | "sha256", number>>;
}

/** What is written into the table: `compiler` and `url`, with `sha256` emptied. */
export interface Resolved {
  readonly compiler: string;
  readonly url: string;
}

const HEADER = /^\s*\[/u;
const MSVC_HEADER = /^\s*\[msvc\]\s*(?:#.*)?$/u;
const KEY = /^\s*(?<key>version|compiler|url|sha256)\s*=\s*"(?<value>[^"]*)"\s*(?:#.*)?$/u;

const refuseIn = (where: string, problem: string): never => {
  throw new RefusalError(`${where}: ${problem}`);
};

/** The string keys of the table that starts after line `start`, up to the next header. */
const keysAfter = (lines: readonly string[], start: number): Record<string, PinKey> => {
  const found: Record<string, PinKey> = {};
  let index = start + ONE;
  while (index < lines.length && !HEADER.test(lines[index] ?? "")) {
    const match = KEY.exec(lines[index] ?? "");
    if (match) {
      const { key = "", value = "" } = match.groups ?? {};
      found[key] = { line: index, value };
    }
    index += ONE;
  }
  return found;
};

/** The `[msvc]` table's keys, by line, in a pin file's lines. */
export const pinLinesOf = (lines: readonly string[], where: string): PinLines => {
  const start = lines.findIndex((line) => MSVC_HEADER.test(line));
  if (start < NONE) {
    return refuseIn(where, "there is no `[msvc]` table");
  }
  const { compiler, sha256, url, version } = keysAfter(lines, start);
  if (!compiler || !sha256 || !url || !version) {
    return refuseIn(
      where,
      "`[msvc]` needs `version`, `compiler`, `url` and `sha256`, each a string on a line of its own",
    );
  }
  return {
    at: { compiler: compiler.line, sha256: sha256.line, url: url.line },
    compiler: compiler.value,
    url: url.value,
    version: version.value,
  };
};

/** Whether the table must be filled: an update of its version emptied `compiler` or `url`. */
export const needsFilling = (pin: Readonly<PinLines>): boolean =>
  pin.compiler === "" || pin.url === "";

/** The lines with `compiler` and `url` written, and `sha256` emptied for pin-sums to fill. */
export const filledLines = (
  lines: readonly string[],
  pin: Readonly<PinLines>,
  resolved: Readonly<Resolved>,
): string[] => {
  const filled = [...lines];
  filled[pin.at.compiler] = `compiler = "${resolved.compiler}"`;
  filled[pin.at.url] = `url = "${resolved.url}"`;
  filled[pin.at.sha256] = 'sha256 = ""';
  return filled;
};

/** The member of a parsed document at a key, or nothing when the document is no table. */
const memberOf = (value: unknown, key: string): unknown => {
  const table: Table = {};
  if (isTable(value)) {
    Object.assign(table, value);
  }
  return table[key];
};

/** The tables in a parsed array, or none when it is no array. */
const tablesIn = (value: unknown): Table[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const entries: unknown[] = value;
  return entries.filter((entry) => isTable(entry));
};

/** A downloaded document, parsed, refused with the file's name when it does not parse. */
const parsedIn = (text: string, parse: (text: string) => unknown, where: string): unknown => {
  try {
    return parse(text);
  } catch (error) {
    return refuseIn(where, `it does not parse: ${messageOf(error)}`);
  }
};

const textAt = (value: unknown, key: string, where: string): string => {
  const member = memberOf(value, key);
  if (typeof member !== "string" || member === "") {
    return refuseIn(where, `it has no \`${key}\``);
  }
  return member;
};

/** The release's fixed-version bootstrapper, from its installer manifest in winget-pkgs. */
export const bootstrapperOf = (manifest: string, version: string, where: string): string => {
  const parsed = parsedIn(manifest, YAML.parse, where);
  const packageVersion = textAt(parsed, "PackageVersion", where);
  if (packageVersion !== version) {
    refuseIn(where, `it is the manifest of ${packageVersion}, not of ${version}`);
  }
  const urls = tablesIn(memberOf(parsed, "Installers"))
    .filter((installer) => installer["Architecture"] === "x64")
    .map((installer) => textAt(installer, "InstallerUrl", where));
  const [url = ""] = urls;
  if (urls.length !== ONE || !BOOTSTRAPPER.test(url)) {
    return refuseIn(
      where,
      "it needs one x64 installer whose `InstallerUrl` is a `vs_BuildTools.exe` on download.visualstudio.microsoft.com or download.microsoft.com",
    );
  }
  return url;
};

/**
 * The address of the Visual Studio manifest a channel manifest names, refused unless the
 * channel's release is the version being pinned: the channel publishes its newest release alone.
 */
export const vsManifestOf = (channel: string, version: string, where: string): string => {
  const parsed = parsedIn(channel, JSON.parse, where);
  const released = textAt(memberOf(parsed, "info"), "productDisplayVersion", where);
  if (released !== version) {
    refuseIn(
      where,
      `the channel's release is ${released}, not ${version}: let the update move to ${released}, or wait until winget-pkgs has it`,
    );
  }
  const item = tablesIn(memberOf(parsed, "channelItems")).find(
    (entry) => entry["id"] === VS_MANIFEST,
  );
  if (!item) {
    refuseIn(where, `it has no item \`${VS_MANIFEST}\``);
  }
  const [payload] = tablesIn(memberOf(item, "payloads"));
  return textAt(payload, "url", where);
};

/** The versions of every package of one name in a Visual Studio manifest; at least one. */
const versionsOf = (packages: readonly Table[], id: string, where: string): string[] => {
  const found = packages.filter((entry) => entry["id"] === id);
  if (found.length === NONE) {
    refuseIn(where, `it has no package \`${id}\``);
  }
  return found.map((entry) => textAt(entry, "version", where));
};

/**
 * The version `cl` prints for the default toolset of a Visual Studio manifest. Every toolset
 * package the Windows jobs install must be of one version.
 */
export const compilerOfManifest = (manifest: string, where: string): string => {
  const parsed = parsedIn(manifest, JSON.parse, where);
  const packages = tablesIn(memberOf(parsed, "packages"));
  const versions = [...new Set(TOOLSET_PACKAGES.flatMap((id) => versionsOf(packages, id, where)))];
  const [version = ""] = versions;
  const match = PRODUCT_VERSION.exec(version);
  if (versions.length !== ONE || !match) {
    return refuseIn(
      where,
      `the toolset packages must share one version \`14.<minor>.<build>\`; they are ${versions.join(", ")}`,
    );
  }
  const { build = "", minor = "" } = match.groups ?? {};
  return `${COMPILER_MAJOR}.${minor}.${build}`;
};

/** The channel manifest of a release's major version, which Microsoft keeps at a fixed address. */
const channelUrlOf = (version: string): string => {
  const [major = ""] = version.split(".");
  return `https://aka.ms/vs/${major}/stable/channel`;
};

const textFrom = async (url: string): Promise<string> => {
  process.stderr.write(`downloading ${url}\n`);
  const text = await fetching(url, async (answer) => {
    const read = await answer.text();
    return read;
  });
  return text;
};

/** What a release pins, from Microsoft's manifests. */
const resolve = async (version: string): Promise<Resolved> => {
  const installerUrl = `${WINGET_MANIFESTS}/${version}/Microsoft.VisualStudio.BuildTools.installer.yaml`;
  const channelUrl = channelUrlOf(version);
  const [installer, channel] = await Promise.all([textFrom(installerUrl), textFrom(channelUrl)]);
  const url = bootstrapperOf(installer, version, installerUrl);
  const vsManifest = vsManifestOf(channel, version, channelUrl);
  const manifest = await textFrom(vsManifest);
  return { compiler: compilerOfManifest(manifest, vsManifest), url };
};

/** Fills the `[msvc]` table of a pin file when its version moved, and says what it did. */
const fillPin = async (path: string): Promise<string> => {
  const content = await readFile(path, "utf8");
  const lines = content.split("\n");
  const pin = pinLinesOf(lines, path);
  if (!needsFilling(pin)) {
    return `${path}: the [msvc] pin of ${pin.version} is complete`;
  }
  const resolved = await resolve(pin.version);
  const filled = filledLines(lines, pin, resolved).join("\n");
  parseToml(filled, path);
  await write(path, filled);
  return `${path}: [msvc] ${pin.version} installs cl ${resolved.compiler}`;
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await fillPin(argv[FILE_ARGUMENT] ?? "pins/environment.toml")}\n`);
  } catch (error) {
    process.stderr.write(`build-tools-pin: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
