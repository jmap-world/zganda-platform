// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Fills every empty `sha256 = ""` of the pin files in a directory with the checksum of the file
 * its `url` names, downloaded now. A checksum already set is never changed, so a pin moves only
 * when a version update empties its checksums. The files are edited line by line, so comments
 * and Renovate's markers stay as they are.
 *
 * Usage: `bun src/pin-sums.ts [dir]`, where the directory defaults to `pins`.
 */

import { CryptoHasher, argv, fetch, write } from "bun";
import { readFile, readdir } from "node:fs/promises";
import { RefusalError } from "./lib";
import { expandUrl } from "./sources";
import { join } from "node:path/posix";
import process from "node:process";

const DIR_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
/** Lines are counted from 1 in messages, as editors count them. */
const FIRST_LINE = 1;

/** A `version`, `url` or `sha256` key, plain or dotted (`assets.source.url`), with its string. */
interface Key {
  readonly line: number;
  readonly prefix: string;
  readonly field: string;
  readonly value: string;
}

/**
 * The keys of one table: the lines from one header to the next. A sub-table, such as
 * `[component.assets.windows-x64]`, belongs to the `[[...]]` entry above it and takes its version.
 */
interface Block {
  readonly sub: boolean;
  readonly keys: readonly Key[];
}

/** One empty checksum: its line, and the address of the file it is the checksum of. */
interface Gap {
  readonly line: number;
  readonly url: string;
}

interface PinFile {
  readonly path: string;
  readonly lines: readonly string[];
  readonly gaps: readonly Gap[];
}

const HEADER = /^\s*(?<open>\[\[?)\s*(?<name>[^\]]+?)\s*\]\]?\s*(?:#.*)?$/u;
const KEY =
  /^\s*(?<prefix>(?:[A-Za-z0-9_-]+\.)*)(?<field>version|url|sha256)\s*=\s*"(?<value>[^"]*)"\s*(?:#.*)?$/u;

/** What a line opens: a table, a sub-table, or nothing. */
const headerOf = (line: string): "none" | "sub" | "table" => {
  const match = HEADER.exec(line);
  if (match === null) {
    return "none";
  }
  const { open = "", name = "" } = match.groups ?? {};
  if (open === "[" && name.includes(".")) {
    return "sub";
  }
  return "table";
};

const keyOf = (line: string, index: number): Key[] => {
  const match = KEY.exec(line);
  if (match === null) {
    return [];
  }
  const { prefix = "", field = "", value = "" } = match.groups ?? {};
  return [{ field, line: index, prefix, value }];
};

const blocksOf = (lines: readonly string[]): Block[] => {
  const blocks: { sub: boolean; keys: Key[] }[] = [];
  let current: { sub: boolean; keys: Key[] } = { keys: [], sub: false };
  blocks.push(current);
  for (const [index, line] of lines.entries()) {
    const header = headerOf(line);
    if (header !== "none") {
      current = { keys: [], sub: header === "sub" };
      blocks.push(current);
    }
    current.keys.push(...keyOf(line, index));
  }
  return blocks;
};

/** The empty checksums of one table, each with its table's `url` of the same dotted prefix. */
const gapsIn = (path: string, block: Block, version: string): Gap[] => {
  const urls = new Map(
    block.keys.filter((key) => key.field === "url").map((key) => [key.prefix, key.value]),
  );
  const empty = block.keys.filter((key) => key.field === "sha256" && key.value === "");
  return empty.map(({ line, prefix }) => {
    const where = `${path}:${String(line + FIRST_LINE)}`;
    if (!urls.has(prefix)) {
      throw new RefusalError(
        `${where}: an empty \`${prefix}sha256\` with no \`${prefix}url\` in its table`,
      );
    }
    const url = urls.get(prefix) ?? "";
    if (url.includes("{") && version === "") {
      throw new RefusalError(`${where}: \`${url}\` needs a version, and its entry has none`);
    }
    return { line, url: expandUrl(url, version) };
  });
};

/** The empty checksums of one file. */
export const gapsOf = (path: string, lines: readonly string[]): Gap[] => {
  let version = "";
  return blocksOf(lines).flatMap((block) => {
    const own = block.keys.find((key) => key.field === "version" && key.prefix === "");
    if (!block.sub) {
      version = "";
    }
    if (own) {
      ({ value: version } = own);
    }
    return gapsIn(path, block, version);
  });
};

/** The SHA-256 of what an address serves, read as it streams in. */
const sumOf = async (url: string): Promise<string> => {
  process.stderr.write(`downloading ${url}\n`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || response.body === null) {
    throw new RefusalError(`${url}: the server answered ${String(response.status)}; fix the url`);
  }
  const reader = response.body.getReader();
  const hasher = new CryptoHasher("sha256");
  const drain = async (): Promise<void> => {
    const chunk: { readonly done: boolean; readonly value?: unknown } = await reader.read();
    if (chunk.done) {
      return;
    }
    const { value } = chunk;
    if (!(value instanceof Uint8Array)) {
      throw new RefusalError(`${url}: the response is not a stream of bytes`);
    }
    hasher.update(value);
    await drain();
  };
  await drain();
  return hasher.digest("hex");
};

/**
 * The checksum of each address. The downloads run one after another, since the toolchain's
 * archives are a gigabyte each.
 */
const sumsOf = async (urls: readonly string[]): Promise<Map<string, string>> => {
  const [first = "", ...rest] = new Set(urls);
  if (first === "") {
    return new Map();
  }
  const sum = await sumOf(first);
  const sums = await sumsOf(rest);
  return sums.set(first, sum);
};

const readPinFile = async (path: string): Promise<PinFile> => {
  const content = await readFile(path, "utf8");
  const lines = content.split("\n");
  return { gaps: gapsOf(path, lines), lines, path };
};

const writeSums = async (pin: PinFile, sums: Readonly<Record<string, string>>): Promise<void> => {
  const filled = [...pin.lines];
  for (const { line, url } of pin.gaps) {
    filled[line] = (pin.lines[line] ?? "").replace('""', `"${sums[url] ?? ""}"`);
  }
  await write(pin.path, filled.join("\n"));
  process.stdout.write(`${pin.path}: ${String(pin.gaps.length)} checksums written\n`);
};

/**
 * Fills the empty checksums of every `.toml` file in a directory. Every download finishes before
 * any file is written, so a failed one leaves every file as it was. Returns how many were filled.
 */
export const fillSums = async (dir: string): Promise<number> => {
  const names = await readdir(dir);
  const pins = await Promise.all(
    names
      .filter((name) => name.endsWith(".toml"))
      .toSorted()
      .map(async (name) => {
        const pin = await readPinFile(join(dir, name));
        return pin;
      }),
  );
  const gaps = pins.flatMap((pin) => pin.gaps);
  const sums = Object.fromEntries(await sumsOf(gaps.map((gap) => gap.url)));
  await Promise.all(
    pins
      .filter((pin) => pin.gaps.length > NONE)
      .map(async (pin) => {
        await writeSums(pin, sums);
      }),
  );
  return gaps.length;
};

if (import.meta.main) {
  try {
    await fillSums(argv[DIR_ARGUMENT] ?? "pins");
  } catch (error) {
    process.stderr.write(`pin-sums: ${String(error)}\n`);
    process.exitCode = FAILURE;
  }
}
