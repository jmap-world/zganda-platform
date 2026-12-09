// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { AptPackage } from "./environment";
import { RefusalError } from "./lib";

/**
 * The MSVC toolset, Windows SDK and compiler a Windows runner provides. They are not pinned, so
 * they are read on the runner and become part of every Windows layer's identity.
 */
export interface MsvcProbe {
  readonly vcToolsVersion: string;
  readonly windowsSdkVersion: string;
  /** The compiler's `_MSC_FULL_VER`, such as `195237029`. */
  readonly msvcFullVersion: string;
}

/** The version apt installed of each package, read in the pinned image on one platform. */
export interface AptProbe {
  readonly packages: Readonly<Record<string, string>>;
}

/** What the probe jobs read on the runners before the identities are computed. */
export interface Probed {
  readonly msvc: Readonly<Partial<Record<"windows-x64" | "windows-arm64", MsvcProbe>>>;
  readonly apt: Readonly<Partial<Record<"linux-x64" | "linux-arm64", AptProbe>>>;
}

/** The keys of the three MSVC versions in an identity's environment and in a layer record. */
export const MSVC_KEYS = {
  fullVersion: "msvc_full_version",
  sdk: "windows_sdk",
  toolset: "msvc_toolset",
} as const;

/** The prefix of an apt package's key in an identity's environment and in a layer record. */
export const APT_KEY_PREFIX = "apt:";

// `cl` with no arguments prints, for example,
// "Microsoft (R) C/C++ Optimizing Compiler Version 19.52.37029.1 for x64".
const CL_VERSION = /\bVersion (?<major>\d+)\.(?<minor>\d+)\.(?<build>\d+)/u;
const MINOR_DIGITS = 2;
const BUILD_DIGITS = 5;
const TRAILING_BACKSLASHES = /\\+$/u;

/**
 * A variable that vcvarsall sets, without the trailing backslash it gives directory-like values.
 * vcvarsall reports success even when it set nothing, so an empty value is refused.
 */
const vcvar = (env: Readonly<Record<string, string | undefined>>, name: string): string => {
  const value = (env[name] ?? "").trim().replace(TRAILING_BACKSLASHES, "");
  if (value === "") {
    throw new RefusalError(
      `\`${name}\` is not set: run \`vcvarsall.bat <x64|arm64>\` before the probe, and check that the runner has the C++ build tools`,
    );
  }
  return value;
};

/**
 * `_MSC_FULL_VER` from `cl`'s banner: the major version, the minor in two digits and the build in
 * five, as the compiler defines the macro.
 */
const msvcFullVersionOf = (banner: string): string => {
  const match = CL_VERSION.exec(banner);
  if (!match) {
    throw new RefusalError(
      "`cl` printed no `Version <major>.<minor>.<build>`: run `cl` with no arguments after vcvarsall, with an English locale",
    );
  }
  const { build = "", major = "", minor = "" } = match.groups ?? {};
  return `${major}${minor.padStart(MINOR_DIGITS, "0")}${build.padStart(BUILD_DIGITS, "0")}`;
};

/**
 * The MSVC versions of a Windows runner: `VCToolsVersion` and `WindowsSDKVersion` as vcvarsall
 * sets them, and `_MSC_FULL_VER` from the banner `cl` prints with no arguments.
 */
export const readProbe = (
  env: Readonly<Record<string, string | undefined>>,
  clBanner: string,
): MsvcProbe => ({
  msvcFullVersion: msvcFullVersionOf(clBanner),
  vcToolsVersion: vcvar(env, "VCToolsVersion"),
  windowsSdkVersion: vcvar(env, "WindowsSDKVersion"),
});

const FIELDS_PER_LINE = 2;

/** One line of `dpkg-query -W -f '${Package}\t${Version}\n'`, as package and version. */
const dpkgLine = (line: string): readonly [string, string] => {
  const fields = line.split("\t");
  const [name = "", version = ""] = fields;
  if (fields.length !== FIELDS_PER_LINE || name === "") {
    throw new RefusalError(
      `\`dpkg-query\` printed \`${line}\`; run it as \`dpkg-query -W -f '\${Package}\\t\${Version}\\n'\``,
    );
  }
  return [name, version];
};

/** The lines of `dpkg-query`'s output, as package → version. */
const dpkgLines = (output: string): Map<string, string> => {
  const found = new Map<string, string>();
  for (const [name, version] of output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => dpkgLine(line))) {
    const before = found.get(name) ?? version;
    if (before !== version) {
      throw new RefusalError(
        `\`dpkg-query\` lists \`${name}\` at both ${before} and ${version}; install one architecture of it`,
      );
    }
    found.set(name, version);
  }
  return found;
};

/**
 * The installed version of each wanted package, from `dpkg-query`'s output after every apt package
 * is installed. A package known to dpkg but not installed has an empty version, and is refused
 * like one that is absent.
 */
export const readAptProbe = (dpkgQuery: string, wanted: readonly AptPackage[]): AptProbe => {
  const installed = dpkgLines(dpkgQuery);
  const packages: Record<string, string> = {};
  for (const { name } of wanted) {
    const version = installed.get(name) ?? "";
    if (version === "") {
      throw new RefusalError(
        `apt package \`${name}\` is not installed: install every [[apt]] package before the probe reads them`,
      );
    }
    packages[name] = version;
  }
  return { packages };
};
