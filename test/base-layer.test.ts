// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { FLAGS_FILE, portableToolchain } from "../src/layers/base-flags";
import { PLATFORMS, VARIANTS, type Variant } from "../src/platform";
import { TOOLCHAIN, contextOf, flagsOf } from "./recipe-support";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { dirname, join } from "node:path/posix";
import { expectRefusal, sumOf } from "./pins-support";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { ALPHA } from "./component-fixture";
import type { BuildContext } from "../src/recipes";
import type { Component } from "../src/pins";
import type { LayerHook } from "../src/layers/index";
import type { Toolchain } from "../src/flags";
import { baseHook } from "../src/layers/base";
import { file } from "bun";
import { refuseUnfoundLibraries } from "../src/checks/pkg-config-libs";
import { tmpdir } from "node:os";

const linuxVariant = (): Variant => {
  const found = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "linux");
  if (!found) {
    throw new Error("VARIANTS has no Linux variant");
  }
  return found;
};
const LINUX = linuxVariant();
const WINDOWS = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "windows") ?? LINUX;

let prefix = "";

beforeEach(async () => {
  prefix = await mkdtemp(join(tmpdir(), "zp-base-hook-"));
});

afterEach(async () => {
  await rm(prefix, { force: true, recursive: true });
});

/** A component of the given name, built into the temporary prefix. */
const contextFor = (name: string): BuildContext => {
  const component: Component = {
    build: "autotools",
    layers: ["base"],
    license: ALPHA.license,
    name,
    options: [],
    optionsBy: {},
    patches: [],
    producer: ALPHA.producer,
    purl: ALPHA.purl,
    sha256: sumOf("1"),
    url: "https://example.org/{version}.tar.xz",
    version: ALPHA.version,
  };
  return Object.assign(contextOf(LINUX, component), { prefix });
};

const exists = async (path: string): Promise<boolean> => {
  const found = await file(join(prefix, path)).exists();
  return found;
};

/** Whether a directory is left in the prefix, empty or not. */
const isDirectory = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(join(prefix, path));
    return found.isDirectory();
  } catch {
    return false;
  }
};

/** The start of a package file that `configure_package_config_file` writes. */
const PACKAGE_INIT = `get_filename_component(PACKAGE_PREFIX_DIR "\${CMAKE_CURRENT_LIST_DIR}/../../../" ABSOLUTE)\n`;

/**
 * What a package installs at `path`: a pkg-config file or a CMake package file naming the
 * prefix, or an empty file.
 */
const installedText = (path: string): string => {
  if (path.endsWith(".pc")) {
    return `prefix=${prefix}\nLibs: -L${prefix}/lib -lz\n`;
  }
  if (path.endsWith("Config.cmake")) {
    return `${PACKAGE_INIT}set(PREFIX "${prefix}")\n`;
  }
  return "";
};

/**
 * Runs a component through the hooks, with `install` as the files its `make install` writes: a
 * pkg-config file naming the prefix, every other file empty.
 */
const build = async (hook: LayerHook, name: string, install: readonly string[]): Promise<void> => {
  const ctx = contextFor(name);
  if (!hook.beforeComponent || !hook.afterComponent) {
    throw new Error("the base layer has no component hooks");
  }
  await hook.beforeComponent(ctx);
  await Promise.all(
    install.map(async (path) => {
      await mkdir(dirname(join(prefix, path)), { recursive: true });
      await file(join(prefix, path)).write(installedText(path));
    }),
  );
  await hook.afterComponent(ctx);
};

const packed = async (hook: LayerHook): Promise<void> => {
  if (!hook.beforePack) {
    throw new Error("the base layer has no pack hook");
  }
  await hook.beforePack({ flags: flagsOf(LINUX), prefix, toolchain: TOOLCHAIN, variant: LINUX });
};

/** Which of the paths are left in the prefix, as files or directories. */
const leftOf = async (paths: readonly string[]): Promise<string[]> => {
  const left = await Promise.all(
    paths.map(async (path) => (await exists(path)) || (await isDirectory(path))),
  );
  return paths.filter((_path, index) => left[index] === true);
};

test("a component with kept files keeps only those; another loses what no component ships", async () => {
  const hook = baseHook();
  await build(hook, "libcanberra", [
    "bin/canberra-boot",
    "include/canberra.h",
    "lib/libcanberra.a",
    "lib/pkgconfig/libcanberra.pc",
    "share/doc/libcanberra/README",
  ]);
  await build(hook, "zlib", ["include/zlib.h", "lib/libz.a", "share/man/man3/zlib.3"]);
  const kept = ["include/canberra.h", "lib/pkgconfig/libcanberra.pc", "lib/libz.a"];
  const gone = ["bin", "share/doc/libcanberra", "share/man"];
  expect(await leftOf([...kept, ...gone])).toEqual(kept);
});

test("a component that does not install a file it is kept for stops the build", async () => {
  await expectRefusal(build(baseHook(), "libcanberra", ["lib/libcanberra.a"]), [
    "include/canberra.h",
  ]);
});

test("packing drops the build-only packages, relocates package files and writes the flags", async () => {
  const hook = baseHook();
  await build(hook, "dotconf", ["include/dotconf.h", "lib/libdotconf.a"]);
  await build(hook, "zlib", ["lib/libz.a", "lib/pkgconfig/zlib.pc"]);
  await packed(hook);
  expect(await exists("lib/libdotconf.a")).toBe(false);
  expect(await exists("include/dotconf.h")).toBe(false);
  expect(await file(join(prefix, "lib/pkgconfig/zlib.pc")).text()).toBe(
    `prefix=\${pcfiledir}/../..\nLibs: -L\${pcfiledir}/../../lib -lz\n`,
  );
  const flags = await file(join(prefix, FLAGS_FILE)).text();
  expect(flags).not.toContain(prefix);
  expect(flags).toContain("{build}");
});

test("packing relocates a CMake package file in a share/<name>/cmake/ directory", async () => {
  const hook = baseHook();
  await build(hook, "zlib", ["lib/libz.a", "share/ECM/cmake/ECMConfig.cmake"]);
  await packed(hook);
  expect(await file(join(prefix, "share/ECM/cmake/ECMConfig.cmake")).text()).toBe(
    `${PACKAGE_INIT}set(PREFIX "\${PACKAGE_PREFIX_DIR}")\n`,
  );
});

const OPENSSL_INSTALLED = [
  "include/openssl/ssl.h",
  "lib/cmake/OpenSSL/OpenSSLConfig.cmake",
  "lib/libcrypto.a",
  "lib/libssl.a",
  "lib/pkgconfig/libcrypto.pc",
  "lib/pkgconfig/libssl.pc",
  "lib/pkgconfig/openssl.pc",
];

test("OpenSSL keeps its headers and pkg-config files for libcups, and no CMake files", async () => {
  await build(baseHook(), "openssl", OPENSSL_INSTALLED);
  const built = [
    "include/openssl/ssl.h",
    "lib/libcrypto.a",
    "lib/libssl.a",
    "lib/pkgconfig/openssl.pc",
  ];
  expect(await leftOf([...built, "lib/cmake"])).toEqual(built);
});

test("OpenSSL packs only its archives, so that Qt's FindOpenSSL finds none in the prefix", async () => {
  const hook = baseHook();
  await build(hook, "openssl", OPENSSL_INSTALLED);
  await packed(hook);
  const archives = ["lib/libcrypto.a", "lib/libssl.a"];
  expect(await leftOf([...archives, "include/openssl", "lib/pkgconfig", "lib/cmake"])).toEqual(
    archives,
  );
});

test("each build of the layer starts with nothing recorded", async () => {
  await build(baseHook(), "dotconf", ["lib/libdotconf.a"]);
  await packed(baseHook());
  expect(await exists("lib/libdotconf.a")).toBe(true);
});

test("packing a base build without the variant's flags is refused, not skipped", async () => {
  const { beforePack } = baseHook();
  if (!beforePack) {
    throw new Error("the base layer has no pack hook");
  }
  await expectRefusal(beforePack({ prefix }), ["per variant"]);
});

test("a toolchain outside the prefix is placed under it, even beside a name that starts alike", () => {
  const outside: Toolchain = {
    ar: TOOLCHAIN.ar,
    cc: TOOLCHAIN.cc,
    cxx: TOOLCHAIN.cxx,
    nm: TOOLCHAIN.nm,
    ranlib: TOOLCHAIN.ranlib,
    readobj: TOOLCHAIN.readobj,
    root: "/deps-other/toolchain",
  };
  expect(portableToolchain(outside, "/deps").root).toBe("{prefix}/toolchain");
});

/** Builds zlib for Windows with the given library, packs it, and runs the finish step's check. */
const packedZlibOnWindows = async (library: string): Promise<void> => {
  const hook = baseHook();
  await build(hook, "zlib", ["include/zlib.h", library, "lib/pkgconfig/zlib.pc"]);
  if (!hook.beforePack) {
    throw new Error("the base layer has no pack hook");
  }
  await hook.beforePack({
    flags: flagsOf(WINDOWS),
    prefix,
    toolchain: TOOLCHAIN,
    variant: WINDOWS,
  });
  await refuseUnfoundLibraries("base", prefix, WINDOWS);
};

test("on Windows a packed base whose zlib.pc names its library passes the finish check", async () => {
  await packedZlibOnWindows("lib/z.lib");
  expect(await exists("lib/z.lib")).toBe(true);
});

test("on Windows a packed base whose zlib.pc names another library is refused", async () => {
  await expectRefusal(packedZlibOnWindows("lib/libzs.lib"), [
    "base",
    "lib/pkgconfig/zlib.pc names -lz",
    "neither the prefix's lib/ nor LIB holds z.lib",
  ]);
});
