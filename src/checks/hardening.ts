// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BinaryFormat, formatOf } from "./binary-format";
import { PLATFORMS, type Variant } from "../platform";
import { type ReadNode, allNamed, items, readobjTree } from "./readobj";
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
  macho: ["--file-headers", "--needed-libs", "--symbols"],
  pe: ["--file-headers", "--needed-libs", "--coff-imports", "--coff-debug-directory"],
};

const SYMBOL_NAME = /^(?<name>[^@\s]+)/u;

/** The symbol's name without its version or string table offset. */
const symbolName = (value: string): string => {
  const match = SYMBOL_NAME.exec(value);
  if (match === null) {
    return "";
  }
  const { name = "" } = match.groups ?? {};
  return name;
};

/** The names of the undefined symbols: what a Mach-O binary imports. */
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

const PE_CHECKS: Readonly<Record<string, Check>> = {
  "dynamic-base": peCharacteristic("IMAGE_DLL_CHARACTERISTICS_DYNAMIC_BASE"),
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
  if (arch === "x64") {
    return withCheck(PE_CHECKS, "cet-compat", peCet);
  }
  return PE_CHECKS;
};

/**
 * The hardening properties that an executable or shared library built for `variant` lacks, one
 * finding each, sorted by property, read with `llvm-readobj`:
 * - Mach-O: `pie` and `stack-protector`.
 * - PE: `dynamic-base`, `high-entropy-va`, `nx-compat`, `guard-cf`, and `cet-compat` on x64.
 *   There is no check for `/GS`: the static C runtime brings its own security cookie into every
 *   program, so a binary compiled with `/GS-` looks the same as one compiled with `/GS`.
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
