// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { COMPILE_TIMEOUT, hostToolchain } from "./host-toolchain";
import type { MarkException, MarkScope } from "../src/checks/mark-exceptions";
import { RefusalError, run } from "../src/lib";
import { afterAll, describe, expect, test } from "bun:test";
import { findUnmarked, refuseUnmarked, unmarkedIn } from "../src/checks/archive-marks";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { READOBJ } from "./readobj-support";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { tmpdir } from "node:os";

const made = await mkdtemp(join(tmpdir(), "archive-marks-test-"));
const root = await realpath(made);
afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** What `llvm-readobj --notes` prints for one object carrying the given x86 features. */
const notesOf = (member: string, features: string): string => `File: ${member}
Format: elf64-x86-64
Arch: x86_64
AddressSize: 64bit
LoadName: <Not found>
NoteSections [
  NoteSection {
    Name: .note.gnu.property
    Notes [
      {
        Owner: GNU
        Type: NT_GNU_PROPERTY_TYPE_0 (property note)
        Property [
          x86 feature: ${features}
        ]
      }
    ]
  }
]
`;

test("an object marked SHSTK alone lacks IBT, and a fully marked one lacks nothing", () => {
  const printed = [notesOf("t.a(a.o)", "IBT, SHSTK"), notesOf("t.a(b.o)", "SHSTK")].join("\n");
  expect(unmarkedIn("lib/t.a", printed)).toEqual([
    { file: "lib/t.a", member: "t.a(b.o)", missing: ["IBT"] },
  ]);
});

test("an archive of bitcode alone, which names no object, lacks nothing", () => {
  expect(unmarkedIn("lib/t.a", "")).toEqual([]);
});

const EXCEPTION: MarkException = {
  arch: "x64",
  archives: ["lib/libasm.a"],
  component: "asm",
  features: ["IBT"],
  layer: "media",
  os: "linux",
  reason: "a test",
};
const SCOPE: MarkScope = { arch: "x64", components: ["asm", "other"], layer: "media", os: "linux" };

/** The refusal `refuseUnmarked` throws for these objects with the one exception, or "". */
const refusalOf = (
  found: readonly Readonly<{ file: string; missing: readonly string[] }>[],
  scope: MarkScope = SCOPE,
): string => {
  const objects = found.map((entry) => ({
    file: entry.file,
    member: `${entry.file}(x.o)`,
    missing: entry.missing,
  }));
  try {
    refuseUnmarked(scope, objects, [EXCEPTION]);
  } catch (error) {
    expect(error).toBeInstanceOf(RefusalError);
    return String(error);
  }
  return "";
};

describe("the exceptions of the marks", () => {
  test("excuse the named feature in the named archive", () => {
    expect(refusalOf([{ file: "lib/libasm.a", missing: ["IBT"] }])).toBe("");
  });

  test("still require every other feature of that archive", () => {
    expect(refusalOf([{ file: "lib/libasm.a", missing: ["IBT", "SHSTK"] }])).toContain("SHSTK");
  });

  test("excuse nothing in another archive", () => {
    const refused = refusalOf([
      { file: "lib/libasm.a", missing: ["IBT"] },
      { file: "lib/libother.a", missing: ["IBT"] },
    ]);
    expect(refused).toContain("lib/libother.a(x.o) (IBT)");
  });

  test("excuse nothing on another architecture, which they do not go stale on", () => {
    const arm: MarkScope = {
      arch: "arm64",
      components: SCOPE.components,
      layer: "media",
      os: "linux",
    };
    expect(refusalOf([{ file: "lib/libasm.a", missing: ["IBT"] }], arm)).toContain("(IBT)");
    expect(refusalOf([], arm)).toBe("");
  });

  test("go stale when the archive lacks the feature no more", () => {
    expect(refusalOf([])).toContain("IBT in lib/libasm.a");
  });

  test("do not go stale in a layer built without their component", () => {
    expect(refusalOf([], { arch: "x64", components: ["other"], layer: "media", os: "linux" })).toBe(
      "",
    );
  });
});

const EVEN = 2;
/** The widths of the fields of an archive member's header, in the System V and GNU `ar` format. */
const WIDTH = { date: 12, group: 6, mode: 8, name: 16, owner: 6, size: 10 } as const;

/** The header of an archive member. */
const memberHeader = (name: string, size: number): string =>
  [
    `${name}/`.padEnd(WIDTH.name),
    "0".padEnd(WIDTH.date),
    "0".padEnd(WIDTH.owner),
    "0".padEnd(WIDTH.group),
    "644".padEnd(WIDTH.mode),
    String(size).padEnd(WIDTH.size),
    "`\n",
  ].join("");

/**
 * Writes an archive of the one object at `archive`. It is written here, not by the host's `ar`:
 * Xcode's leaves out a member that is not Mach-O.
 */
const writeArchive = async (archive: string, object: string): Promise<void> => {
  const bytes = await file(object).bytes();
  const header = Buffer.from(`!<arch>\n${memberHeader("answer.o", bytes.length)}`);
  const padding = Buffer.alloc(bytes.length % EVEN, "\n");
  await file(archive).write(Buffer.concat([header, bytes, padding]));
};

/** An archive in `lib/` of the prefix, of an x64 Linux object compiled with the given options. */
const archiveWith = async (name: string, options: readonly string[]): Promise<string> => {
  const toolchain = await hostToolchain();
  const source = join(root, `${name}.c`);
  const object = join(root, `${name}.o`);
  await file(source).write("int answer(void) { return 42; }\n");
  const target = "--target=x86_64-unknown-linux-gnu";
  await run([toolchain.cc, target, ...options, "-c", source, "-o", object]);
  await mkdir(join(root, "lib"), { recursive: true });
  await writeArchive(join(root, "lib", `${name}.a`), object);
  return `lib/${name}.a`;
};

// MSVC compiles no ELF objects.
test.skipIf(process.platform === "win32")(
  "an archive compiled without -fcf-protection is found, and one compiled with it is not",
  async () => {
    const bare = await archiveWith("libbare", []);
    const marked = await archiveWith("libmarked", ["-fcf-protection=full"]);
    const found = await findUnmarked(root, [bare, marked, "lib/libbare.pc"], READOBJ);
    expect(found.map((entry) => [entry.file, entry.missing])).toEqual([[bare, ["IBT", "SHSTK"]]]);
  },
  COMPILE_TIMEOUT,
);
