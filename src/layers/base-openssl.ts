// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { definedIn, exportedBy, refuseExported } from "../checks/exported";
import { PLATFORMS } from "../platform";
import type { PackContext } from "./index";
import { file } from "bun";
import { join } from "node:path/posix";
import process from "node:process";
import { run } from "../lib";

/**
 * On Linux, libcups links a static OpenSSL, while Qt loads the system's libssl into the same
 * process at run time. A program must therefore not export the static copy's symbols, or the
 * system's libssl would bind to them. A program that opens an encrypted connection with libcups
 * is linked as consumers link it, through `cups.pc`, and its dynamic symbol table is compared
 * with the symbols the OpenSSL archives define.
 */

const WORDS = /\s+/u;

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

/** What linking the program needs: the variant's flags and compiler, and the prefix. */
interface Linking {
  readonly flags: NonNullable<PackContext["flags"]>;
  readonly prefix: string;
  readonly toolchain: NonNullable<PackContext["toolchain"]>;
}

/** Compiles and links the program in `work`, as a consumer links libcups, and returns its path. */
const linkProgram = async (
  { flags, prefix, toolchain }: Linking,
  work: string,
): Promise<string> => {
  const source = join(work, "cups-tls.c");
  const program = join(work, "cups-tls");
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
      ...(await cupsLibs(prefix)),
    ],
    { env: flags.env },
  );
  return program;
};

/** Links the program against the layer's libcups and refuses it if it exports OpenSSL. */
export const checkOpensslHidden = async (ctx: PackContext, work: string): Promise<void> => {
  const { flags, prefix, toolchain, variant } = ctx;
  if (!flags || !toolchain || !variant || PLATFORMS[variant.platform].os !== "linux") {
    return;
  }
  const program = await linkProgram({ flags, prefix, toolchain }, work);
  const archives = ["libssl.a", "libcrypto.a"].map((name) => join(prefix, "lib", name));
  const [exported, defined] = await Promise.all([
    exportedBy(toolchain.nm, program),
    definedIn(toolchain.nm, archives),
  ]);
  refuseExported(exported, defined, "libcups and its static OpenSSL");
  process.stdout.write(
    `checked: a program linking libcups exports none of the ${String(defined.length)} symbols of the static OpenSSL (${String(exported.length)} exported in all)\n`,
  );
};
