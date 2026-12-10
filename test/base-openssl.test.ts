// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { TOOLCHAIN, flagsOf } from "./recipe-support";
import { afterAll, beforeAll, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import type { BasePack } from "../src/layers/base";
import { checkOpensslHidden } from "../src/layers/base-openssl";
import { expectRefusal } from "./pins-support";
import { join } from "node:path/posix";
import process from "node:process";
import { tmpdir } from "node:os";

/**
 * The check links a program with the layer's compiler and reads its symbols with `llvm-nm`.
 * Here the tools are scripts that stand in for them: the compiler writes its arguments into the
 * program, and `nm` reports `SSL_new` for a program that was asked to export every symbol
 * and not to hide the static OpenSSL, as the real linker would.
 */
const LINUX = ((): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "linux");
  if (!found) {
    throw new Error("VARIANTS has no Linux variant");
  }
  return found;
})();

const EXECUTABLE = 0o755;
const EXCLUDE = "-Wl,--exclude-libs,libssl.a:libcrypto.a";

const CC = `#!/bin/sh
all="$*"
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; fi
  shift
done
printf '%s\\n' "$all" > "$out"
`;

const NM = `#!/bin/sh
for last; do :; done
case "$*" in
  *--dynamic*)
    echo main
    if grep -q -e --export-dynamic "$last" && ! grep -q -e --exclude-libs "$last"; then
      [ "$FAKE_UNHIDDEN_LEAKS" = "no" ] || echo SSL_new
    fi
    [ -z "$FAKE_CONSUMER_LEAKS" ] || echo SSL_free
    ;;
  *)
    echo SSL_new
    echo SSL_free
    ;;
esac
`;

const PKG_CONFIG = `#!/bin/sh
cat "$PKG_CONFIG_LIBDIR/libs.txt"
`;

const made = await mkdtemp(join(tmpdir(), "base-openssl-test-"));
const root = await realpath(made);
const bin = join(root, "bin");
const savedPath = process.env["PATH"];

const script = async (name: string, body: string): Promise<string> => {
  const path = join(bin, name);
  await writeFile(path, body);
  await chmod(path, EXECUTABLE);
  return path;
};

beforeAll(async () => {
  await mkdir(bin);
  await script("pkg-config", PKG_CONFIG);
  process.env["PATH"] = `${bin}:${savedPath ?? ""}`;
});

afterAll(async () => {
  process.env["PATH"] = savedPath ?? "";
  await rm(root, { force: true, recursive: true });
});

/** A pack context whose `cups.pc` gives the libraries, and a work directory. */
const packWith = async (libs: string): Promise<Readonly<{ pack: BasePack; work: string }>> => {
  const prefix = await mkdtemp(join(root, "prefix-"));
  await mkdir(join(prefix, "lib", "pkgconfig"), { recursive: true });
  await writeFile(join(prefix, "lib", "pkgconfig", "libs.txt"), `${libs}\n`);
  const work = await mkdtemp(join(root, "work-"));
  const toolchain = {
    ar: TOOLCHAIN.ar,
    cc: await script("cc", CC),
    cxx: TOOLCHAIN.cxx,
    nm: await script("nm", NM),
    ranlib: TOOLCHAIN.ranlib,
    readobj: TOOLCHAIN.readobj,
    root: TOOLCHAIN.root,
  };
  const { cxxflags, env, rustflags } = flagsOf(LINUX);
  const pack = {
    flags: { cflags: [], cxxflags, env, ldflags: [], rustflags },
    prefix,
    toolchain,
    variant: LINUX,
  };
  return { pack, work };
};

const checkWith = async (libs: string): Promise<void> => {
  const { pack, work } = await packWith(libs);
  await checkOpensslHidden(pack, work);
};

test.skipIf(process.platform === "win32")(
  "a cups.pc that hides the static OpenSSL passes",
  async () => {
    await checkWith(`-lcups -lz ${EXCLUDE}`);
  },
);

test.skipIf(process.platform === "win32")(
  "a cups.pc without the exclusion is refused before anything is linked",
  async () => {
    await expectRefusal(checkWith("-lcups -lz"), ["cups.pc does not hide", EXCLUDE]);
  },
);

test.skipIf(process.platform === "win32")(
  "a check whose unhidden program leaks nothing is refused, since it could not fail",
  async () => {
    process.env["FAKE_UNHIDDEN_LEAKS"] = "no";
    try {
      await expectRefusal(checkWith(`-lcups ${EXCLUDE}`), ["exports none of its symbols"]);
    } finally {
      delete process.env["FAKE_UNHIDDEN_LEAKS"];
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a program that still exports the OpenSSL's symbols is refused, naming one",
  async () => {
    process.env["FAKE_CONSUMER_LEAKS"] = "yes";
    try {
      await expectRefusal(checkWith(`-lcups ${EXCLUDE}`), ["exports", "SSL_free"]);
    } finally {
      delete process.env["FAKE_CONSUMER_LEAKS"];
    }
  },
);
