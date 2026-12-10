// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, run } from "../lib";
import { definedIn, exportedBy, refuseExported } from "../checks/exported";
import type { BasePack } from "./base";
import { PLATFORMS } from "../platform";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";

/**
 * On Linux, libcups links a static OpenSSL, while Qt loads the system's libssl into the same
 * process at run time. A program or shared library must therefore not export the static copy's
 * symbols, or the system's libssl would bind to them. `cups.pc` hides them with
 * `-Wl,--exclude-libs`. A program that opens an encrypted connection with libcups is linked three
 * times, and its dynamic symbol table compared with the symbols the OpenSSL archives define: as
 * consumers link it, which must export none; exporting every symbol it can, as a shared library
 * does, which must still export none; and the same without the exclusion, which must export
 * them, or the check could not fail.
 */

const WORDS = /\s+/u;
const EXCLUDE = "-Wl,--exclude-libs,libssl.a:libcrypto.a";
const EXPORT_ALL = "-Wl,--export-dynamic";
const WHAT = "libcups and its static OpenSSL";
const NONE = 0;

/** A program that uses libcups' TLS, so that the link pulls OpenSSL in. */
const PROGRAM = `#include <cups/cups.h>
int main(void) {
  http_t *http = httpConnect2("localhost", 631, NULL, AF_UNSPEC, HTTP_ENCRYPTION_ALWAYS, 1, 1, NULL);
  httpClose(http);
  return 0;
}
`;

/** The link options `cups.pc` gives a static link, from the layer's own pkg-config files. */
const cupsLibs = async (prefix: string): Promise<string[]> => {
  const printed = await run(["pkg-config", "--static", "--libs", "cups"], {
    env: { PKG_CONFIG_LIBDIR: join(prefix, "lib", "pkgconfig") },
  });
  return printed.trim().split(WORDS);
};

type Linking = Pick<BasePack, "flags" | "prefix" | "toolchain">;

/** Compiles and links the program in `work` with the given link options, and returns its path. */
const linkProgram = async (
  { flags, prefix, toolchain }: Linking,
  work: string,
  link: Readonly<{ name: string; options: readonly string[] }>,
): Promise<string> => {
  const source = join(work, `${link.name}.c`);
  const program = join(work, link.name);
  await file(source).write(PROGRAM);
  await run(
    [
      toolchain.cc,
      ...flags.cflags,
      `-I${join(prefix, "include")}`,
      source,
      "-o",
      program,
      ...flags.ldflags,
      ...link.options,
    ],
    { env: flags.env },
  );
  return program;
};

/** What a linked program exports, and what the static OpenSSL defines. */
interface Exports {
  readonly exported: readonly string[];
  readonly defined: readonly string[];
}

/** What a program linked with the given options exports, and what the OpenSSL archives define. */
const exportsWith = async (
  ctx: BasePack,
  work: string,
  link: Readonly<{ name: string; options: readonly string[] }>,
): Promise<Exports> => {
  const archives = ["libssl.a", "libcrypto.a"].map((name) => join(ctx.prefix, "lib", name));
  const program = await linkProgram(ctx, work, link);
  const [exported, defined] = await Promise.all([
    exportedBy(ctx.toolchain.nm, program),
    definedIn(ctx.toolchain.nm, archives),
  ]);
  return { defined, exported };
};

/** How many of the OpenSSL's symbols the program exports. */
const leakedCount = ({ defined, exported }: Exports): number => {
  const known = new Set(defined);
  return exported.filter((name) => known.has(name)).length;
};

/** The libcups link options, refused unless they hide the static OpenSSL. */
const hidingLibs = async (ctx: BasePack): Promise<string[]> => {
  if (PLATFORMS[ctx.variant.platform].os !== "linux") {
    throw new RefusalError(`libcups is built for Linux only, not for ${ctx.variant.platform}`);
  }
  const libs = await cupsLibs(ctx.prefix);
  if (!libs.includes(EXCLUDE)) {
    throw new RefusalError(`cups.pc does not hide the static OpenSSL with ${EXCLUDE}`);
  }
  return libs;
};

/** Links the program against the layer's libcups three ways, and refuses what it must refuse. */
export const checkOpensslHidden = async (ctx: BasePack, work: string): Promise<void> => {
  const libs = await hidingLibs(ctx);
  const unhidden = libs.filter((option) => option !== EXCLUDE);
  const [consumer, all, leaked] = await Promise.all([
    exportsWith(ctx, work, { name: "cups-tls", options: libs }),
    exportsWith(ctx, work, { name: "cups-tls-all", options: [EXPORT_ALL, ...libs] }),
    exportsWith(ctx, work, { name: "cups-tls-unhidden", options: [EXPORT_ALL, ...unhidden] }),
  ]);
  refuseExported(consumer.exported, consumer.defined, WHAT);
  refuseExported(all.exported, all.defined, `${WHAT}, with ${EXPORT_ALL},`);
  const leakedWithout = leakedCount(leaked);
  if (leakedWithout === NONE) {
    throw new RefusalError(
      `a program linking ${WHAT} with ${EXPORT_ALL} and without ${EXCLUDE} exports none of its symbols, so the check cannot fail`,
    );
  }
  process.stdout.write(
    `checked: a program linking libcups exports no symbol of the static OpenSSL, also with ${EXPORT_ALL}; without ${EXCLUDE} it exports ${String(leakedWithout)}\n`,
  );
};
