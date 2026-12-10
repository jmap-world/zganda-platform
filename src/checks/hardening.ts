// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BinaryFormat, formatOf } from "./binary-format";
import { PLATFORMS, type Variant } from "../platform";
import { type ReadNode, allNamed, items, readobjTree } from "./readobj";
import { FORTIFIABLE } from "./fortifiable";
import { byCodeUnits } from "../tree";

/** A hardening property that a binary lacks. */
export interface Finding {
  readonly file: string;
  readonly missing: string;
}

/** What one format's checks see: the binary as `llvm-readobj` prints it, and the variant. */
interface Seen {
  readonly tree: ReadNode;
  readonly variant: Variant;
}

type Check = (seen: Seen) => boolean;

const OPTIONS: Readonly<Record<BinaryFormat, readonly string[]>> = {
  elf: [
    "--file-headers",
    "--program-headers",
    "--dynamic-table",
    "--notes",
    "--needed-libs",
    "--dyn-syms",
  ],
  macho: ["--file-headers", "--needed-libs", "--symbols"],
  pe: [
    "--file-headers",
    "--needed-libs",
    "--coff-imports",
    "--coff-load-config",
    "--coff-debug-directory",
  ],
};

const DYNAMIC_ENTRY = /^0x[0-9A-Fa-f]+\s+(?<tag>\S+)\s+(?<value>.*)$/u;
const SYMBOL_NAME = /^(?<name>[^@\s]+)/u;
const CHECKED_CALL = /^__\w+_chk$/u;
const NO_ADDRESS = /^0x0*$/u;
const WORDS = /[\s,]+/u;
const NONE = 0;

/** The words of the dynamic table entries tagged `tag`: `FLAGS` gives `BIND_NOW`, for one. */
const dynamicWords = (tree: ReadNode, tag: string): string[] =>
  allNamed(tree, "DynamicSection")
    .flatMap((section) => items(section))
    .flatMap((line) => {
      const entry = DYNAMIC_ENTRY.exec(line);
      if (entry === null) {
        return [];
      }
      const { tag: found = "", value = "" } = entry.groups ?? {};
      if (found !== tag) {
        return [];
      }
      return value.split(WORDS);
    });

/** The program headers of one segment type, such as `PT_GNU_STACK`. */
const segments = (tree: ReadNode, type: string): ReadNode[] =>
  allNamed(tree, "ProgramHeader").filter((header) =>
    header.children.some((child) => child.name === "Type" && child.value.startsWith(`${type} `)),
  );

/** The symbol's name without its version (`@GLIBC_2.4`) or string table offset. */
const symbolName = (value: string): string => {
  const match = SYMBOL_NAME.exec(value);
  if (match === null) {
    return "";
  }
  const { name = "" } = match.groups ?? {};
  return name;
};

/** The names of the undefined symbols: what an ELF or Mach-O binary imports. */
const imports = (tree: ReadNode): Set<string> =>
  new Set(
    allNamed(tree, "Symbol")
      .filter((symbol) =>
        symbol.children.some(
          (child) =>
            (child.name === "Section" && child.value.startsWith("Undefined")) ||
            (child.name === "Type" && child.value.startsWith("Undef")),
        ),
      )
      .flatMap((symbol) => allNamed(symbol, "Name").map((name) => symbolName(name.value))),
  );

/** The feature names of a GNU property note entry, such as `x86 feature: IBT, SHSTK`. */
const propertyFeatures = (tree: ReadNode, label: string): string[] =>
  allNamed(tree, "Property")
    .flatMap((property) => property.children)
    .filter((entry) => entry.name === label)
    .flatMap((entry) => entry.value.split(WORDS));

const hasAll = (found: readonly string[], wanted: readonly string[]): boolean =>
  wanted.every((name) => found.includes(name));

/** A position-independent executable is a shared object, as every shared library is. */
const elfPie: Check = ({ tree }) =>
  allNamed(tree, "ElfHeader")
    .flatMap((header) => header.children)
    .some((field) => field.name === "Type" && field.value.startsWith("SharedObject"));

const elfBindNow: Check = ({ tree }) =>
  dynamicWords(tree, "FLAGS").includes("BIND_NOW") || dynamicWords(tree, "FLAGS_1").includes("NOW");

const elfRelro: Check = ({ tree }) => segments(tree, "PT_GNU_RELRO").length > NONE;

/** A `PT_GNU_STACK` segment without `PF_X`; with none, the loader may make the stack executable. */
const elfNxStack: Check = ({ tree }) => {
  const stacks = segments(tree, "PT_GNU_STACK");
  return (
    stacks.length > NONE &&
    !stacks.some((stack) => items(stack).some((flag) => flag.startsWith("PF_X ")))
  );
};

const elfStackProtector: Check = ({ tree }) => imports(tree).has("__stack_chk_fail");

/**
 * A binary that imports a function `_FORTIFY_SOURCE` can replace must import at least one checked
 * form. ASan builds leave fortification out, since AddressSanitizer does not intercept the
 * checked forms.
 */
const elfFortify: Check = ({ tree, variant }) => {
  if (variant.kind === "asan") {
    return true;
  }
  const imported = [...imports(tree)];
  if (!imported.some((name) => FORTIFIABLE.has(name))) {
    return true;
  }
  return imported.some((name) => CHECKED_CALL.test(name));
};

const elfCet: Check = ({ tree }) => hasAll(propertyFeatures(tree, "x86 feature"), ["IBT", "SHSTK"]);

/** Only an executable carries `MH_PIE`; a dylib or bundle is always position independent. */
const machoPie: Check = ({ tree }) => {
  const executable = allNamed(tree, "FileType").some((type) => type.value.startsWith("Executable"));
  return !executable || items(tree).some((flag) => flag.startsWith("MH_PIE "));
};

const machoStackProtector: Check = ({ tree }) => imports(tree).has("___stack_chk_fail");

/** Whether the PE optional header or debug directory sets this characteristic. */
const peCharacteristic =
  (name: string): Check =>
  ({ tree }) =>
    items(tree).some((flag) => flag.startsWith(`${name} `));

/** The security cookie of `/GS`: the load configuration names its address. */
const peSecurityCookie: Check = ({ tree }) =>
  allNamed(tree, "LoadConfig")
    .flatMap((config) => allNamed(config, "SecurityCookie"))
    .some((cookie) => !NO_ADDRESS.test(cookie.value));

const ELF_CHECKS: Readonly<Record<string, Check>> = {
  "bind-now": elfBindNow,
  fortify: elfFortify,
  "nx-stack": elfNxStack,
  pie: elfPie,
  relro: elfRelro,
  "stack-protector": elfStackProtector,
};

const PE_CHECKS: Readonly<Record<string, Check>> = {
  "dynamic-base": peCharacteristic("IMAGE_DLL_CHARACTERISTICS_DYNAMIC_BASE"),
  gs: peSecurityCookie,
  "guard-cf": peCharacteristic("IMAGE_DLL_CHARACTERISTICS_GUARD_CF"),
  "high-entropy-va": peCharacteristic("IMAGE_DLL_CHARACTERISTICS_HIGH_ENTROPY_VA"),
  "nx-compat": peCharacteristic("IMAGE_DLL_CHARACTERISTICS_NX_COMPAT"),
};

const peCet = peCharacteristic("IMAGE_DLL_CHARACTERISTICS_EX_CET_COMPAT");

/** The checks, and one more. */
const withCheck = (
  checks: Readonly<Record<string, Check>>,
  name: string,
  check: Check,
): Readonly<Record<string, Check>> =>
  Object.fromEntries([...Object.entries(checks), [name, check]]);

/** The checks of a format, by the name of the property each looks for, for a variant. */
const checksFor = (format: BinaryFormat, variant: Variant): Readonly<Record<string, Check>> => {
  const { arch } = PLATFORMS[variant.platform];
  if (format === "macho") {
    return { pie: machoPie, "stack-protector": machoStackProtector };
  }
  if (format === "pe") {
    if (arch === "x64") {
      return withCheck(PE_CHECKS, "cet-compat", peCet);
    }
    return PE_CHECKS;
  }
  if (arch === "x64") {
    return withCheck(ELF_CHECKS, "cet", elfCet);
  }
  /*
   * An arm64 binary would carry BTI and PAC in its GNU property note, which lld sets only when
   * every input has them. glibc 2.39's start files (Scrt1.o, crti.o, crtn.o) are not marked, so
   * no program or library linked against them has the property, and forcing it with
   * `-z force-bti` would make the start files' indirect branch targets trap. The code is still
   * compiled with `-mbranch-protection=standard`; `gnuPropertyFeatures` reads the property for
   * when the start files are marked.
   */
  return ELF_CHECKS;
};

/**
 * The hardening properties that an executable or shared library built for `variant` lacks, one finding
 * each, sorted by property, read with `llvm-readobj`:
 * - ELF: `pie`, `bind-now`, `relro`, `nx-stack`, `stack-protector` (an import of
 *   `__stack_chk_fail`), `fortify`, and on x64 `cet` (IBT and SHSTK, from the GNU property
 *   note).
 * - Mach-O: `pie` and `stack-protector`.
 * - PE: `dynamic-base`, `high-entropy-va`, `nx-compat`, `guard-cf`, `gs` (a load configuration
 *   with a security cookie), and `cet-compat` on x64.
 */
export const checkHardening = async (
  file: string,
  variant: Variant,
  readobj: string,
): Promise<Finding[]> => {
  const format = await formatOf(file);
  const tree = await readobjTree(readobj, file, OPTIONS[format]);
  const seen = { tree, variant };
  return Object.entries(checksFor(format, variant))
    .filter((entry: readonly [string, Check]) => {
      const [, check] = entry;
      return !check(seen);
    })
    .map((entry: readonly [string, Check]): Finding => {
      const [missing] = entry;
      return { file, missing };
    })
    .toSorted((first: Finding, second: Finding) => byCodeUnits(first.missing, second.missing));
};

/**
 * The features of an ELF file's GNU property note, such as `IBT` and `SHSTK` on x64 or `BTI` and
 * `PAC` on arm64, sorted.
 */
export const gnuPropertyFeatures = async (file: string, readobj: string): Promise<string[]> => {
  const tree = await readobjTree(readobj, file, ["--notes"]);
  return [
    ...propertyFeatures(tree, "x86 feature"),
    ...propertyFeatures(tree, "aarch64 feature"),
  ].toSorted(byCodeUnits);
};
