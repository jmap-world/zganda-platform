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

import { CryptoHasher, argv, write } from "bun";
import { isTable, parseToml } from "./toml-table";
import { readFile, readdir } from "node:fs/promises";
import { RefusalError } from "./lib";
import { expandUrl } from "./sources";
import { fetching } from "./download";
import { join } from "node:path/posix";
import process from "node:process";

const DIR_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
/** Lines are counted from 1 in messages, as editors count them. */
const FIRST_LINE = 1;
const SHA256_LENGTH = 64;

/** A `name`, `version`, `url` or `sha256` key, plain or dotted (`assets.source.url`), with its string. */
interface Key {
  readonly line: number;
  readonly prefix: string;
  readonly field: string;
  readonly value: string;
}

/**
 * The keys of one table: the lines from one header to the next. A sub-table, such as
 * `[component.assets.windows-x64]`, belongs to the `[[...]]` entry above it and takes its version.
 * `header` is the header as written, such as `[msvc]`, or nothing above the first one.
 */
interface Block {
  readonly header: string;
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

/** Stands in for each checksum while a file is checked for one that cannot be filled. */
const STAND_IN = "0".repeat(SHA256_LENGTH);

const HEADER = /^\s*(?<open>\[\[?)\s*(?<name>[^\]]+?)\s*\]\]?\s*(?:#.*)?$/u;
const KEY =
  /^\s*(?<prefix>(?:[A-Za-z0-9_-]+\.)*)(?<field>name|version|url|sha256)\s*=\s*"(?<value>[^"]*)"\s*(?:#.*)?$/u;

/** What a line's strings and comment hide from the bracket count. */
const STRINGS_AND_COMMENT = /"(?:[^"\\]|\\.)*"|'[^']*'|#.*$/gu;

/** How many more arrays are open after a line than before it. */
const depthChange = (line: string): number => {
  const bare = line.replaceAll(STRINGS_AND_COMMENT, "");
  return bare.split("[").length - bare.split("]").length;
};

/**
 * What a line opens: a table, a sub-table, or nothing. Inside an array that spans lines (`depth`
 * above zero) a line holding a bracketed element is a value, not a header.
 */
const headerOf = (line: string, depth: number): "none" | "sub" | "table" => {
  const match = HEADER.exec(line);
  if (match === null || depth > NONE) {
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

/** What each line opens, counting the arrays open at its start. */
const headersOf = (lines: readonly string[]): ("none" | "sub" | "table")[] => {
  let depth = NONE;
  return lines.map((line) => {
    const header = headerOf(line, depth);
    depth += depthChange(line);
    return header;
  });
};

const blocksOf = (lines: readonly string[]): Block[] => {
  const headers = headersOf(lines);
  let current: { header: string; sub: boolean; keys: Key[] } = { header: "", keys: [], sub: false };
  const blocks = [current];
  for (const [index, line] of lines.entries()) {
    const header = headers[index] ?? "none";
    if (header !== "none") {
      current = { header: line.trim(), keys: [], sub: header === "sub" };
      blocks.push(current);
    }
    current.keys.push(...keyOf(line, index));
  }
  return blocks;
};

/** The entry a table belongs to: its name, for messages, and the version its addresses take. */
type Entry = Readonly<Record<"name" | "version", string>>;

/** The value of a table's own key, or `otherwise` when it has none. */
const ownValue = (block: Block, field: string, otherwise: string): string =>
  (block.keys.find((key) => key.field === field && key.prefix === "") ?? { value: otherwise })
    .value;

/** The empty checksums of one table, each with its table's `url` of the same dotted prefix. */
const gapsIn = (path: string, block: Block, entry: Entry): Gap[] => {
  const urls = new Map(
    block.keys.filter((key) => key.field === "url").map((key) => [key.prefix, key.value]),
  );
  const empty = block.keys.filter((key) => key.field === "sha256" && key.value === "");
  return empty.map(({ line, prefix }) => {
    const where = `${path}:${String(line + FIRST_LINE)}: \`${entry.name}\``;
    const url = urls.get(prefix) ?? "";
    if (url === "") {
      throw new RefusalError(`${where}: \`${prefix}url\` is missing or empty; set it first`);
    }
    if (url.includes("{") && entry.version === "") {
      throw new RefusalError(`${where}: \`${url}\` needs a version, and its entry has none`);
    }
    return { line, url: expandUrl(url, entry.version) };
  });
};

/** The empty checksums of one file. */
export const gapsOf = (path: string, lines: readonly string[]): Gap[] => {
  let entry: Entry = { name: "", version: "" };
  return blocksOf(lines).flatMap((block) => {
    if (!block.sub) {
      entry = { name: block.header, version: "" };
    }
    entry = {
      name: ownValue(block, "name", entry.name),
      version: ownValue(block, "version", entry.version),
    };
    return gapsIn(path, block, entry);
  });
};

/**
 * The SHA-256 of what an address serves, read as it streams in. A download that fails in a way
 * that may pass is started again from the beginning, with a new hash.
 */
const sumOf = async (url: string): Promise<string> => {
  process.stderr.write(`downloading ${url}\n`);
  const sum = await fetching(url, async (answer) => {
    const hasher = new CryptoHasher("sha256");
    for await (const chunk of answer.chunks()) {
      hasher.update(chunk);
    }
    return hasher.digest("hex");
  });
  return sum;
};

/**
 * The checksum of each address. The downloads run one after another, since the toolchain's
 * four archives are about 2.5 GB together.
 */
const sumsOf = async (urls: readonly string[]): Promise<Map<string, string>> => {
  const [first, ...rest] = new Set(urls);
  if (typeof first !== "string") {
    return new Map();
  }
  const sum = await sumOf(first);
  const sums = await sumsOf(rest);
  return sums.set(first, sum);
};

/** The lines with each gap filled by the checksum of its address. */
const filledLines = (pin: PinFile, sumFor: (url: string) => string): string[] => {
  const filled = [...pin.lines];
  for (const { line, url } of pin.gaps) {
    filled[line] = (pin.lines[line] ?? "").replace('""', `"${sumFor(url)}"`);
  }
  return filled;
};

/** Where a key sits under another, as a dotted path. */
const under = (at: string, key: string): string => {
  if (at === "") {
    return key;
  }
  return `${at}.${key}`;
};

/** The empty `sha256` values in a parsed TOML value, each with the entry it belongs to. */
const emptySums = (value: unknown, at: string, entry: string): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, index) =>
      emptySums(item, `${at}[${String(index)}]`, entry),
    );
  }
  if (!isTable(value)) {
    return [];
  }
  const { name } = value;
  let owner = entry;
  if (typeof name === "string") {
    owner = name;
  }
  return Object.keys(value).flatMap((key) => {
    const item = value[key];
    if (key === "sha256" && item === "") {
      return [`\`${under(at, key)}\` of \`${owner}\``];
    }
    return emptySums(item, under(at, key), owner);
  });
};

/**
 * Refuses a file with an empty checksum the line scan cannot fill, such as one inside an inline
 * table, before anything is downloaded: filled, the file must hold no empty `sha256`.
 */
const refuseUnfillable = (pin: PinFile): void => {
  const left = emptySums(parseToml(filledLines(pin, () => STAND_IN).join("\n"), pin.path), "", "");
  if (left.length > NONE) {
    throw new RefusalError(
      `${pin.path}: pin-sums cannot fill ${left.join(", ")}; write each \`sha256 = ""\` on a line of its own, in the table of its \`url\``,
    );
  }
};

const readPinFile = async (path: string): Promise<PinFile> => {
  const content = await readFile(path, "utf8");
  const lines = content.split("\n");
  const pin = { gaps: gapsOf(path, lines), lines, path };
  refuseUnfillable(pin);
  return pin;
};

const writeSums = async (pin: PinFile, sums: Readonly<Record<string, string>>): Promise<void> => {
  await write(pin.path, filledLines(pin, (url) => sums[url] ?? "").join("\n"));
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
