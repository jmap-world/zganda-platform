// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILD_ONLY, KEPT, missingKept } from "../src/layers/base";
import { type Component, optionsFor, readEnvironment, readPins } from "../src/pins";
import { type Flags, type Toolchain, flagsFor } from "../src/flags";
import { PLATFORMS, type PlatformId, VARIANTS } from "../src/platform";
import { PREFIX, TOOLCHAIN } from "./recipe-support";
import { describe, expect, test } from "bun:test";
import { flagsJson, portableToolchain } from "../src/layers/base-flags";
import { relocateCmake, relocatePc } from "../src/layers/base-relocate";
import { byCodeUnits } from "../src/tree";

const PINS = await readPins("pins", { forBuild: true });
const ENVIRONMENT = await readEnvironment("pins");
const BASE = PINS.filter((entry) => entry.layers.includes("base"));
const NOT_FOUND = -1;
const LINUX: readonly PlatformId[] = ["linux-x64", "linux-arm64"];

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
  dotconf: [],
  expat: [
    "-DEXPAT_BUILD_TOOLS=OFF",
    "-DEXPAT_BUILD_EXAMPLES=OFF",
    "-DEXPAT_BUILD_TESTS=OFF",
    "-DEXPAT_BUILD_DOCS=OFF",
  ],
  fontconfig: ["-Ddoc=disabled", "-Dtests=disabled", "-Dtools=disabled"],
  freetype: [],
  gettext: ["--disable-java", "--disable-csharp", "--disable-libasprintf", "--without-emacs"],
  "gettext-runtime": ["--disable-java", "--disable-csharp", "--disable-libasprintf"],
  harfbuzz: ["-Dtests=disabled", "-Ddocs=disabled", "-Dutilities=disabled"],
  hunspell: [],
  libcanberra: ["--disable-gtk-doc"],
  libcups: ["--with-components=libcups"],
  libdbus: ["-Dmessage_bus=false", "-Dtools=false", "-Dmodular_tests=disabled"],
  libiconv: [],
  "libjpeg-turbo": ["-DWITH_TURBOJPEG=OFF", "-DWITH_TOOLS=OFF", "-DWITH_TESTS=OFF"],
  libltdl: [],
  libogg: ["-DINSTALL_DOCS=OFF", "-DBUILD_TESTING=OFF"],
  libpng: ["-DPNG_TESTS=OFF", "-DPNG_TOOLS=OFF"],
  libsndfile: ["-DBUILD_PROGRAMS=OFF", "-DBUILD_EXAMPLES=OFF", "-DBUILD_TESTING=OFF"],
  libvorbis: [],
  libxkbcommon: ["-Denable-tools=false", "-Denable-docs=false"],
  openssl: ["no-apps", "no-tests", "no-docs"],
  pcre2: ["-DPCRE2_BUILD_PCRE2GREP=OFF", "-DPCRE2_BUILD_TESTS=OFF"],
  "speech-dispatcher": ["--disable-python", "--disable-doc"],
  "wayland-protocols": ["-Dtests=false"],
  xz: ["-DXZ_DOC=OFF", "-DBUILD_TESTING=OFF"],
  zlib: ["-DZLIB_BUILD_TESTING=OFF"],
  zstd: ["-DZSTD_BUILD_PROGRAMS=OFF", "-DZSTD_BUILD_TESTS=OFF", "-DZSTD_BUILD_CONTRIB=OFF"],
};

/** The base libraries each one is built against, which must come before it in the file. */
const USES: Readonly<Record<string, readonly string[]>> = {
  fontconfig: ["freetype", "expat"],
  freetype: ["zlib", "bzip2", "libpng", "brotli"],
  harfbuzz: ["freetype"],
  libcanberra: ["libvorbis", "libogg", "libltdl"],
  libcups: ["openssl", "zlib"],
  libdbus: ["expat"],
  libpng: ["zlib"],
  libvorbis: ["libogg"],
  "speech-dispatcher": ["dotconf", "libsndfile"],
};

const aptJobsOf = (name: string): readonly string[] => {
  const found = ENVIRONMENT.apt.find((entry) => entry.name === name);
  if (!found) {
    return [];
  }
  return found.jobs;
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

test("fontconfig reads the system's and the user's configuration, and builds no cache", () => {
  expect(
    lacking("fontconfig", ["-Dsysconfdir=/etc", "-Dlocalstatedir=/var", "-Dcache-build=disabled"]),
  ).toEqual([]);
});

test("libdbus builds the library alone, with no message bus and no tools", () => {
  expect(lacking("libdbus", ["-Dmessage_bus=false", "-Dtools=false"])).toEqual([]);
  expect(named("libdbus").platforms).toEqual(LINUX);
});

test("libcups uses the layer's OpenSSL and no DNS-SD, and keeps only the library", () => {
  expect(
    lacking("libcups", ["--with-components=libcups", "--with-tls=openssl", "--with-dnssd=no"]),
  ).toEqual([]);
  expect(named("libcups").platforms).toEqual(LINUX);
  const { libcups: kept = [] } = KEPT;
  expect(kept.filter((path) => path.startsWith("bin/") || path.startsWith("sbin/"))).toEqual([]);
});

test("OpenSSL is static, for libcups alone, with no programs, tests or documentation", () => {
  const openssl = named("openssl");
  expect(openssl.build).toBe("openssl");
  expect(lacking("openssl", ["no-shared", "no-apps", "no-tests", "no-docs"])).toEqual([]);
  expect(openssl.platforms).toEqual(LINUX);
});

test("libcanberra builds its PulseAudio driver in, and links the system's libpulse", () => {
  expect(lacking("libcanberra", ["--enable-pulse", "--with-builtin=pulse"])).toEqual([]);
  expect(named("libcanberra").platforms).toEqual(LINUX);
  expect(aptJobsOf("libpulse-dev")).toContain("base");
});

test("speech-dispatcher builds only its client library, against the system's GLib", () => {
  const speech = named("speech-dispatcher");
  expect(speech.platforms).toEqual(LINUX);
  expect(speech.patches.map((patch) => patch.file)).toContain(
    "patches/speech-dispatcher/0002-build-only-the-client-library.patch",
  );
  expect(KEPT["speech-dispatcher"]).toContain("lib/libspeechd.a");
  expect(aptJobsOf("libglib2.0-dev")).toContain("base");
});

test("dotconf and libsndfile are built only for speech-dispatcher's configure, and packed nowhere", () => {
  expect([...BUILD_ONLY].toSorted()).toEqual(["dotconf", "libsndfile"]);
  for (const name of BUILD_ONLY) {
    expect(named(name).platforms).toEqual(LINUX);
  }
});

test("no static GLib or libffi is built: one process holds one GLib", () => {
  const names = PINS.map((entry) => entry.name);
  expect(names).not.toContain("glib");
  expect(names).not.toContain("libffi");
});

test("macOS builds the whole of gettext with its own libintl, keeping msgfmt and msgmerge", () => {
  const gettext = named("gettext");
  expect(gettext.build).toBe("autotools");
  expect(gettext.platforms).toEqual(["macos-arm64"]);
  expect(gettext.options).toContain("--with-included-libintl");
  expect(gettext.options).not.toContain("--disable-nls");
  const { gettext: kept = [] } = KEPT;
  expect(kept).toContain("bin/msgfmt");
  expect(kept).toContain("bin/msgmerge");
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

test("PCRE2's MSVC static libraries keep the plain names Qt looks for, through an option", () => {
  if (!WINDOWS) {
    throw new Error("VARIANTS has no Windows variant");
  }
  const pcre2 = named("pcre2");
  expect(optionsFor(pcre2, WINDOWS)).toContain("-DPCRE2_STATIC_LIBRARY_POSTFIX=");
  expect(pcre2.patches).toEqual([]);
});

test("flagsJson parses back to the same flags, with the keys of every object sorted", () => {
  if (!WINDOWS) {
    throw new Error("VARIANTS has no Windows variant");
  }
  const flags: Flags = flagsFor(WINDOWS, TOOLCHAIN, { buildRoot: "/work", epoch: 1 });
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
