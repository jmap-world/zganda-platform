// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The fields `DPKG_QUERY_FORMAT` asks for, of the packages a small install in the container
 * leaves: package, state, version, Pre-Depends, Depends and Provides.
 */
const ROWS: readonly (readonly string[])[] = [
  ["libc6", "ii ", "2.39-0ubuntu8.4", "", "libgcc-s1", ""],
  [
    "libgcc-s1",
    "ii ",
    "14.2.0-4ubuntu2~24.04",
    "",
    "gcc-14-base (= 14.2.0-4ubuntu2~24.04), libc6 (>= 2.35)",
    "",
  ],
  ["gcc-14-base", "ii ", "14.2.0-4ubuntu2~24.04", "", "", ""],
  [
    "libc6-dev",
    "ii ",
    "2.39-0ubuntu8.4",
    "",
    "libc6 (= 2.39-0ubuntu8.4), libc-dev-bin (= 2.39-0ubuntu8.4), linux-libc-dev, libcrypt-dev",
    "libc-dev",
  ],
  ["libc-dev-bin", "ii ", "2.39-0ubuntu8.4", "", "libc6 (>> 2.39), libc6 (<< 2.40)", ""],
  ["linux-libc-dev", "ii ", "6.8.0-60.63", "", "", ""],
  ["libcrypt-dev", "ii ", "1:4.4.36-4build1", "", "libcrypt1 (= 1:4.4.36-4build1)", ""],
  ["libcrypt1", "ii ", "1:4.4.36-4build1", "libc6 (>= 2.36)", "", ""],
  [
    "libdbus-1-dev",
    "ii ",
    "1.14.10-4ubuntu4.1",
    "",
    "libdbus-1-3 (= 1.14.10-4ubuntu4.1), pkg-config | pkgconf, xml-core",
    "",
  ],
  ["libdbus-1-3", "ii ", "1.14.10-4ubuntu4.1", "", "libc6 (>= 2.34), libsystemd0", ""],
  ["libsystemd0", "ii ", "255.4-1ubuntu8.6", "libc6 (>= 2.39)", "", ""],
  ["pkgconf", "ii ", "1.8.1-2build1", "", "libpkgconf3 (>= 1.8.1), pkgconf-bin", "pkg-config"],
  ["libpkgconf3", "ii ", "1.8.1-2build1", "", "libc6 (>= 2.34)", ""],
  ["pkgconf-bin", "ii ", "1.8.1-2build1", "", "libpkgconf3 (>= 1.8.1)", ""],
  ["xml-core", "ii ", "0.19", "", "sgml-base:any (>= 1.28)", ""],
  ["sgml-base", "ii ", "1.31", "awk", "", ""],
  ["mawk", "ii ", "1.3.4.20240123-1build1", "libc6 (>= 2.38)", "", "awk"],
  ["libssl3t64", "rc ", "3.0.13-0ubuntu3.4", "", "", ""],
  ["zlib1g", "ii ", "1:1.3.dfsg-3.1ubuntu2.1", "libc6 (>= 2.14)", "", "libz1"],
];

/** What `dpkg-query -W -f "$DPKG_QUERY_FORMAT"` prints for those packages. */
export const DPKG = ROWS.map((row) => `${row.join("\t")}\n`).join("");

/** The closure of `libc6-dev`, which only the toolchain and base layers install. */
export const LIBC6_DEV_CLOSURE = [
  "gcc-14-base",
  "libc-dev-bin",
  "libc6",
  "libc6-dev",
  "libcrypt-dev",
  "libcrypt1",
  "libgcc-s1",
  "linux-libc-dev",
];

/** The text with one package's version changed. */
export const withVersion = (dpkg: string, name: string, version: string): string =>
  dpkg
    .split("\n")
    .map((line) => {
      const [first = "", state = "", , ...rest] = line.split("\t");
      if (first !== name) {
        return line;
      }
      return [first, state, version, ...rest].join("\t");
    })
    .join("\n");
