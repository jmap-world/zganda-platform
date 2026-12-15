// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type ReadNode, allNamed, parseReadobj } from "./readobj";
import { RefusalError, run } from "../lib";

/**
 * The checks of the toolchain itself: that a rustc's LLVM is no newer than the platform's, whose
 * bitcode the two must share for cross-language LTO, and that the C++ runtime and start objects
 * the toolchain layer builds carry the control-flow marks and the stack protector.
 */

const LINE_BREAK = /\r?\n/u;
const LLVM_LINE = /^LLVM version:\s*(?<version>\S+)\s*$/u;
const VERSION = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$/u;
const WORDS = /[\s,]+/u;
const STACK_CHECK = /^\s*U\s+__stack_chk_fail$/mu;
const SAME = 0;
const NEXT = 1;

/** The version on the `LLVM version:` line of `rustc -vV`, such as `23.1.5`. */
export const llvmOfRustc = (rustcVerbose: string): string => {
  for (const line of rustcVerbose.split(LINE_BREAK)) {
    const found = LLVM_LINE.exec(line.trim());
    if (found) {
      const { version = "" } = found.groups ?? {};
      return version;
    }
  }
  throw new RefusalError("`rustc -vV` printed no `LLVM version:` line: pass its whole output");
};

/** A version's three numbers, or a refusal naming it. */
const partsOf = (version: string, whose: string): number[] => {
  const found = VERSION.exec(version);
  if (!found) {
    throw new RefusalError(`${whose} LLVM version \`${version}\` is not <major>.<minor>.<patch>`);
  }
  const { major = "", minor = "", patch = "" } = found.groups ?? {};
  return [major, minor, patch].map(Number);
};

/**
 * Refuses a rustc whose LLVM is newer than the platform's. The platform's linker reads the
 * bitcode of both in a cross-language LTO link, and an older LLVM cannot read a newer one's.
 */
export const checkLlvm = (rustcLlvm: string, platformLlvm: string): void => {
  const rustc = partsOf(rustcLlvm, "rustc's");
  const platform = partsOf(platformLlvm, "the platform's");
  const differs = rustc.findIndex((part, index) => part !== platform[index]);
  if (differs < SAME) {
    return;
  }
  if ((rustc[differs] ?? SAME) > (platform[differs] ?? SAME)) {
    throw new RefusalError(
      `rustc's LLVM ${rustcLlvm} is newer than the platform's LLVM ${platformLlvm}: use a rustc with LLVM ${platformLlvm} or older, or a platform built with a newer LLVM`,
    );
  }
};

/** The features of every GNU property note entry in a node, such as `IBT` or `BTI`. */
const propertyFeatures = (node: ReadNode): string[] =>
  allNamed(node, "Property")
    .flatMap((property) => property.children)
    .filter((entry) => entry.name.endsWith(" feature"))
    .flatMap((entry) => entry.value.split(WORDS));

/** An object of an archive, or a single object, and the GNU property features it carries. */
export interface Marked {
  readonly member: string;
  readonly features: readonly string[];
}

/**
 * The features of each object `llvm-readobj --notes` printed: for an archive, one `File:` line
 * per member, each followed by that member's notes.
 */
const featuresOf = (tree: ReadNode): Marked[] => {
  const { children } = tree;
  const files = children.flatMap((child, index) => {
    if (child.name !== "File") {
      return [];
    }
    return [{ member: child.value, start: index }];
  });
  const ends = [
    ...files.slice(NEXT).map(({ start }: Readonly<{ start: number }>) => start),
    children.length,
  ];
  return files.map((entry: Readonly<{ member: string; start: number }>, which) => ({
    features: children
      .slice(entry.start + NEXT, ends[which])
      .flatMap((child) => propertyFeatures(child)),
    member: entry.member,
  }));
};

/**
 * The features of each ELF object of an archive or object file, from what
 * `llvm-readobj --notes` printed for it. A member of LLVM bitcode is not an object yet and is
 * left out: its marks are given when it is compiled at link time.
 */
export const featuresByObject = (printed: string): Marked[] => featuresOf(parseReadobj(printed));

/** What the marks check reads with. */
export interface MarkTools {
  readonly readobj: string;
  readonly nm: string;
}

/**
 * The objects that lack one of the GNU property features `wanted`, such as `IBT` and `SHSTK`,
 * each as `<file>(<member>): <missing>`, from what `llvm-readobj --notes` printed for an ELF
 * archive or object file, `file`. Output that names no object at all is refused too: a check
 * that read nothing has shown nothing.
 */
export const missingFromNotes = (
  printed: string,
  wanted: readonly string[],
  file = "the file",
): string[] => {
  const objects = featuresByObject(printed);
  if (objects.length === SAME) {
    return [`${file}: llvm-readobj read no object`];
  }
  return objects.flatMap(({ member, features }) => {
    const missing = wanted.filter((feature) => !features.includes(feature));
    if (missing.length === SAME) {
      return [];
    }
    return [`${member}: ${missing.join(", ")}`];
  });
};

/** The objects of an ELF archive or object file that lack a wanted GNU property feature. */
const missingFeatures = async (
  file: string,
  wanted: readonly string[],
  readobj: string,
): Promise<string[]> => {
  const printed = await run([readobj, "--notes", file]);
  return missingFromNotes(printed, wanted, file);
};

/** Whether any object of an archive calls `__stack_chk_fail`, the stack protector's failure. */
export const callsStackCheck = async (archive: string, nm: string): Promise<boolean> => {
  const printed = await run([nm, "--undefined-only", archive]);
  return STACK_CHECK.test(printed);
};

/**
 * Refuses archives and objects of which an object lacks a wanted GNU property feature, and
 * archives of which no object calls the stack protector's failure function.
 */
export const checkMarks = async (
  checked: Readonly<{ archives: readonly string[]; objects: readonly string[] }>,
  wanted: Readonly<{ archives: readonly string[]; objects: readonly string[] }>,
  tools: MarkTools,
): Promise<void> => {
  const lacking = await Promise.all([
    ...checked.archives.map(async (file) => {
      const missing = await missingFeatures(file, wanted.archives, tools.readobj);
      if (!(await callsStackCheck(file, tools.nm))) {
        missing.push(`${file}: no object calls __stack_chk_fail`);
      }
      return missing;
    }),
    ...checked.objects.map(async (file) => {
      const missing = await missingFeatures(file, wanted.objects, tools.readobj);
      return missing;
    }),
  ]);
  const found = lacking.flat();
  if (found.length > SAME) {
    throw new RefusalError(
      `the toolchain's runtime objects lack the platform's hardening: ${found.join("; ")}`,
    );
  }
};
