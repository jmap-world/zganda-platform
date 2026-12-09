// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { AptProbe } from "./apt-probe";
import { RefusalError } from "./lib";
import { isTable } from "./toml-table";

export {
  APT_KEY_PREFIX,
  type AptProbe,
  DPKG_QUERY_FORMAT,
  aptVersionsOf,
  readAptProbe,
} from "./apt-probe";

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

const MSVC_FIELDS = ["vcToolsVersion", "windowsSdkVersion", "msvcFullVersion"] as const;

const refuseProbed = (where: string, problem: string): never => {
  throw new RefusalError(`${where} is not a probe: ${problem}`);
};

/** A JSON object whose every value is a string. */
const stringsOf = (value: unknown, where: string, what: string): Record<string, string> => {
  if (!isTable(value)) {
    return refuseProbed(where, `${what} must be an object`);
  }
  const found: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      refuseProbed(where, `${what}.${key} must be a string`);
    }
    found[key] = String(entry);
  }
  return found;
};

const msvcOf = (value: unknown, where: string): MsvcProbe => {
  const fields = stringsOf(value, where, "an MSVC probe");
  const [vcToolsVersion = "", windowsSdkVersion = "", msvcFullVersion = ""] = MSVC_FIELDS.map(
    (field) => fields[field] ?? refuseProbed(where, `an MSVC probe needs \`${field}\``),
  );
  return { msvcFullVersion, vcToolsVersion, windowsSdkVersion };
};

const isNames = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((member) => typeof member === "string");

/** Each `[[apt]]` package → the package names of its closure. */
const closuresOf = (value: unknown, where: string): Record<string, string[]> => {
  if (!isTable(value)) {
    return refuseProbed(where, "an apt probe's `closures` must be an object");
  }
  const lists: Record<string, string[]> = {};
  for (const [name, members] of Object.entries(value)) {
    if (!isNames(members)) {
      return refuseProbed(where, `the closure of \`${name}\` must be a list of package names`);
    }
    lists[name] = [...members];
  }
  return lists;
};

const aptOf = (value: unknown, where: string): AptProbe => {
  if (!isTable(value)) {
    return refuseProbed(where, "an apt probe must be an object");
  }
  return {
    closures: closuresOf(value["closures"], where),
    packages: stringsOf(value["packages"], where, "an apt probe's `packages`"),
  };
};

/** Each platform's probe of one kind, refusing a platform that has none of that kind. */
const probesOf = <Probe>(
  value: unknown,
  where: string,
  kind: Readonly<{
    name: string;
    platforms: readonly string[];
    read: (probe: unknown, where: string) => Probe;
  }>,
): Record<string, Probe> => {
  if (!isTable(value)) {
    return refuseProbed(where, `it needs an \`${kind.name}\` object`);
  }
  const found: Record<string, Probe> = {};
  for (const [platform, probe] of Object.entries(value)) {
    if (!kind.platforms.includes(platform)) {
      refuseProbed(where, `\`${platform}\` has no ${kind.name} probe`);
    }
    found[platform] = kind.read(probe, where);
  }
  return found;
};

/** The probes of every platform, from the JSON the probe jobs' results were assembled into. */
export const parseProbed = (text: string, where: string): Probed => {
  const parsed: unknown = JSON.parse(text);
  if (!isTable(parsed)) {
    return refuseProbed(where, "it needs `apt` and `msvc` objects");
  }
  return {
    apt: probesOf(parsed["apt"], where, {
      name: "apt",
      platforms: ["linux-x64", "linux-arm64"],
      read: aptOf,
    }),
    msvc: probesOf(parsed["msvc"], where, {
      name: "msvc",
      platforms: ["windows-x64", "windows-arm64"],
      read: msvcOf,
    }),
  };
};
