// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, readEnvironment, readPins } from "../src/pins";
import { KEPT, missingKept } from "../src/layers/base";
import { PLATFORMS, type PlatformId, VARIANTS } from "../src/platform";
import { PREFIX, TOOLCHAIN, flagsOf } from "./recipe-support";
import { describe, expect, test } from "bun:test";
import { flagsJson, portableToolchain } from "../src/layers/base-flags";
import { relocateCmake, relocatePc } from "../src/layers/base-relocate";
import type { Toolchain } from "../src/flags";
import { byCodeUnits } from "../src/tree";

const PINS = await readPins("pins", { forBuild: true });
const ENVIRONMENT = await readEnvironment("pins");
const BASE = PINS.filter((entry) => entry.layers.includes("base"));
const NOT_FOUND = -1;

const named = (name: string): Component => {
  const found = BASE.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no base component ${name}`);
  }
  return found;
};

/**
 * For each base component, the options that turn off its tests, examples, documentation and
 * programs, as far as the project has such options. A component added to the layer must be
 * added here, with what its project offers.
 */
const SWITCHED_OFF: Readonly<Record<string, readonly string[]>> = {
  brotli: ["-DBROTLI_BUILD_TOOLS=OFF", "-DBROTLI_DISABLE_TESTS=ON"],
  bzip2: ["-DBZIP2_SKIP_TOOLS=ON"],
  freetype: [],
  gettext: ["--disable-java", "--disable-csharp", "--disable-libasprintf", "--without-emacs"],
  "gettext-runtime": ["--disable-java", "--disable-csharp", "--disable-libasprintf"],
  harfbuzz: ["-Dtests=disabled", "-Ddocs=disabled", "-Dutilities=disabled"],
  libiconv: [],
  "libjpeg-turbo": ["-DWITH_TURBOJPEG=OFF", "-DWITH_TOOLS=OFF", "-DWITH_TESTS=OFF"],
  libpng: ["-DPNG_TESTS=OFF", "-DPNG_TOOLS=OFF"],
  pcre2: ["-DPCRE2_BUILD_PCRE2GREP=OFF", "-DPCRE2_BUILD_TESTS=OFF"],
  xz: ["-DXZ_DOC=OFF", "-DBUILD_TESTING=OFF"],
  zlib: ["-DZLIB_BUILD_TESTING=OFF"],
  zstd: ["-DZSTD_BUILD_PROGRAMS=OFF", "-DZSTD_BUILD_TESTS=OFF", "-DZSTD_BUILD_CONTRIB=OFF"],
};

/** The base libraries each one is built against, which must come before it in the file. */
const USES: Readonly<Record<string, readonly string[]>> = {
  freetype: ["zlib", "bzip2", "libpng", "brotli"],
  harfbuzz: ["freetype"],
  libpng: ["zlib"],
};

/** The options of `wanted` that the component lacks. */
const lacking = (name: string, wanted: readonly string[]): string[] => {
  const { options } = named(name);
  return wanted.filter((option) => !options.includes(option));
};

test("every base component has its switched-off options listed, and none is unknown", () => {
  expect(BASE.map((entry) => entry.name).toSorted()).toEqual(Object.keys(SWITCHED_OFF).toSorted());
});

describe.each(Object.entries(SWITCHED_OFF))("%s", (name, wanted) => {
  test("turns off its tests, examples, documentation and programs", () => {
    expect(lacking(name, wanted)).toEqual([]);
  });
});

test("each component comes after the base libraries it is built against", () => {
  const order = BASE.map((entry) => entry.name);
  for (const [name, uses] of Object.entries(USES)) {
    for (const used of uses) {
      expect(order.indexOf(used)).not.toBe(NOT_FOUND);
      expect(order.indexOf(used)).toBeLessThan(order.indexOf(name));
    }
  }
});

test("no static GLib or libffi is built: one process holds one GLib", () => {
  const names = PINS.map((entry) => entry.name);
  expect(names).not.toContain("glib");
  expect(names).not.toContain("libffi");
});

test("macOS builds the whole of gettext with its own libintl, keeping the programs that make catalogues", () => {
  const gettext = named("gettext");
  expect(gettext.build).toBe("autotools");
  expect(gettext.platforms).toEqual(["macos-arm64"]);
  expect(gettext.options).toContain("--with-included-libintl");
  expect(gettext.options).not.toContain("--disable-nls");
  const { gettext: kept = [] } = KEPT;
  for (const program of ["msgen", "msgfilter", "msgfmt", "msgmerge", "xgettext"]) {
    expect(kept).toContain(`bin/${program}`);
  }
});

const WINDOWS_ONLY: readonly PlatformId[] = ["windows-x64", "windows-arm64"];
const source = (entry: Component): readonly (string | undefined)[] => [
  entry.version,
  entry.url,
  entry.sha256,
];

test("Windows builds libiconv, and gettext's runtime from the same release as macOS's gettext", () => {
  const gettext = named("gettext");
  const runtime = named("gettext-runtime");
  const iconv = named("libiconv");
  expect([iconv.build, runtime.build]).toEqual(["autotools", "autotools"]);
  expect([iconv.platforms, runtime.platforms]).toEqual([WINDOWS_ONLY, WINDOWS_ONLY]);
  expect(runtime.directory).toBe("gettext-runtime");
  expect(source(runtime)).toEqual(source(gettext));
});

test("gettext's runtime builds its own libintl, without a version resource or a program", () => {
  const runtime = named("gettext-runtime");
  expect(runtime.patches.map((patch) => patch.file)).toContain(
    "patches/gettext-runtime/0002-link-no-version-resource-into-the-static-library.patch",
  );
  expect(runtime.options).toContain("--with-included-libintl");
  expect(runtime.options).not.toContain("--disable-nls");
  const { "gettext-runtime": kept = [] } = KEPT;
  expect(kept).toContain("include/libintl.h");
  expect(kept.filter((path) => path.startsWith("bin/"))).toEqual([]);
});

test("Windows takes msgfmt and msgmerge from the pinned MSYS2, in every layer that runs them", () => {
  const msys2 = ENVIRONMENT.tools.find((tool) => tool.name === "msys2");
  if (!msys2) {
    throw new Error("pins/environment.toml has no msys2 tool");
  }
  expect(msys2.platforms).toEqual(WINDOWS_ONLY);
  for (const job of ["base", "qt-rest", "kde"] as const) {
    expect(msys2.jobs).toContain(job);
  }
});

test("a kept file named in full that a component did not install is reported missing", () => {
  expect(missingKept("gettext-runtime", ["lib/intl.lib", "lib/libintl.la"])).toEqual([
    "include/libintl.h",
  ]);
  expect(missingKept("gettext-runtime", ["include/libintl.h", "lib/intl.lib"])).toEqual([]);
  expect(missingKept("zlib", [])).toEqual([]);
});

const WINDOWS = VARIANTS.find((variant) => PLATFORMS[variant.platform].os === "windows");

test("flagsJson parses back to the same flags, with the keys of every object sorted", () => {
  if (!WINDOWS) {
    throw new Error("VARIANTS has no Windows variant");
  }
  const flags = flagsOf(WINDOWS);
  const text = flagsJson(flags);
  expect(JSON.parse(text)).toEqual(flags);
  expect(text.endsWith("}\n")).toBe(true);
  const keysInOrder = (value: unknown): void => {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const keys = Object.keys(value);
      expect(keys).toEqual(keys.toSorted(byCodeUnits));
      for (const item of Object.values(value)) {
        keysInOrder(item);
      }
    }
  };
  keysInOrder(JSON.parse(text));
});

test("a pkg-config file finds the prefix from its own place, in every spelling of a Windows path", () => {
  const text = "prefix=D:/zp/prefix\nlibdir=d:/zp/prefix/lib\nLibs: -L/d/zp/prefix/lib -lz\n";
  const at = `\${pcfiledir}/../..`;
  expect(relocatePc(text, "D:/zp/prefix")).toBe(
    `prefix=${at}\nlibdir=${at}/lib\nLibs: -L${at}/lib -lz\n`,
  );
});

test("a CMake package file names the prefix through the variable it sets, and only then", () => {
  const targets =
    'get_filename_component(_IMPORT_PREFIX ...)\nset(L "/zp/prefix/lib/libbrotlidec.a")\n';
  expect(relocateCmake(targets, "/zp/prefix")).toBe(
    `get_filename_component(_IMPORT_PREFIX ...)\nset(L "\${_IMPORT_PREFIX}/lib/libbrotlidec.a")\n`,
  );
  const other = 'set(L "/zp/prefix/lib/libz.a")\n';
  expect(relocateCmake(other, "/zp/prefix")).toBe(other);
});

test("a CMake package file that only mentions the prefix variable is left as it is", () => {
  const mentions = '# Included before _IMPORT_PREFIX is set.\nset(L "/zp/prefix/lib/libz.a")\n';
  expect(relocateCmake(mentions, "/zp/prefix")).toBe(mentions);
  const configured = `get_filename_component(PACKAGE_PREFIX_DIR ...)\n${mentions}`;
  expect(relocateCmake(configured, "/zp/prefix")).toContain(
    `set(L "\${PACKAGE_PREFIX_DIR}/lib/libz.a")`,
  );
});

test("a file of one configuration's targets uses the variable of the file that includes it", () => {
  const targets = [
    "set_target_properties(mad PROPERTIES",
    `  IMPORTED_LOCATION_RELEASE "\${_IMPORT_PREFIX}/lib/libmad.dylib"`,
    '  IMPORTED_SONAME_RELEASE "/zp/prefix/lib/libmad.0.dylib"',
    "  )",
  ].join("\n");
  expect(relocateCmake(targets, "/zp/prefix")).toContain(
    `IMPORTED_SONAME_RELEASE "\${_IMPORT_PREFIX}/lib/libmad.0.dylib"`,
  );
});

test("the flags' toolchain names MSVC's programs by name on Windows, and the rest from {prefix}", () => {
  const msvc = "C:/Program Files/Microsoft Visual Studio/18/VC/Tools/MSVC/14.52/bin/HostX64/x64";
  const windows: Toolchain = {
    ar: `${msvc}/lib.exe`,
    cc: `${msvc}/cl.exe`,
    cxx: `${msvc}/cl.exe`,
    nm: "D:/zp/prefix/toolchain/bin/llvm-nm.exe",
    ranlib: `${msvc}/lib.exe`,
    readobj: "D:/zp/prefix/toolchain/bin/llvm-readobj.exe",
    root: msvc,
  };
  expect(portableToolchain(windows, "D:/zp/prefix")).toEqual({
    ar: "lib.exe",
    cc: "cl.exe",
    cxx: "cl.exe",
    nm: "{prefix}/toolchain/bin/llvm-nm.exe",
    ranlib: "lib.exe",
    readobj: "{prefix}/toolchain/bin/llvm-readobj.exe",
    root: "{prefix}/toolchain",
  });
  expect(portableToolchain(TOOLCHAIN, PREFIX)).toEqual({
    ar: "{prefix}/bin/llvm-ar",
    cc: "{prefix}/bin/clang",
    cxx: "{prefix}/bin/clang++",
    nm: "{prefix}/bin/llvm-nm",
    ranlib: "{prefix}/bin/llvm-ranlib",
    readobj: "{prefix}/bin/llvm-readobj",
    root: "{prefix}",
  });
});
