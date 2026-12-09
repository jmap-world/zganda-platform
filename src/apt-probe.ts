// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { AptPackage } from "./environment";
import { RefusalError } from "./lib";

/**
 * What apt installed for the `[[apt]]` packages, read in the pinned image on one platform. apt
 * installs whatever the image's archive offers, and a package pulls in others, so a layer depends
 * on the installed version of every package in the dependency closure of its own packages.
 */
export interface AptProbe {
  /** Each package of any closure → its installed version. */
  readonly packages: Readonly<Record<string, string>>;
  /** Each `[[apt]]` package → every package of its closure, itself included, sorted. */
  readonly closures: Readonly<Record<string, readonly string[]>>;
}

/** The prefix of an apt package's key in an identity's environment and in a layer record. */
export const APT_KEY_PREFIX = "apt:";

/**
 * The `-f` format of the `dpkg-query -W` run whose output `readAptProbe` reads: one line per
 * package, with its state, version, and the relations the closure follows.
 */
const DPKG_FIELDS = [
  "Package",
  "db:Status-Abbrev",
  "Version",
  "Pre-Depends",
  "Depends",
  "Provides",
] as const;
export const DPKG_QUERY_FORMAT = `${DPKG_FIELDS.map((field) => `\${${field}}`).join(String.raw`\t`)}${String.raw`\n`}`;

interface Entry {
  readonly name: string;
  /** Whether dpkg has the package installed, not only known or left as configuration. */
  readonly installed: boolean;
  readonly version: string;
  /** Each dependency, as its alternatives: one of them must be installed. */
  readonly needs: readonly (readonly string[])[];
  readonly provides: readonly string[];
}

const STATE = 1;
const INSTALLED = "i";
const NONE = 0;
const NO_NEEDS: Pick<Entry, "needs"> = { needs: [] };

/** The package names of a relation field, without version constraints or architectures. */
const relations = (field: string): string[][] =>
  field
    .split(",")
    .map((group) =>
      group
        .split("|")
        .map((alternative) => alternative.replaceAll(/\(.*?\)|\[.*?\]|<.*?>/gu, "").trim())
        .map((alternative) => alternative.replace(/:.*$/u, ""))
        .filter((name) => name !== ""),
    )
    .filter((group: readonly string[]) => group.length > NONE);

/** One line of `dpkg-query`'s output. */
const dpkgLine = (line: string): Entry => {
  const fields = line.split("\t");
  const [name = "", state = "", version = "", preDepends = "", depends = "", provides = ""] =
    fields;
  if (fields.length !== DPKG_FIELDS.length || name === "") {
    throw new RefusalError(
      `\`dpkg-query\` printed \`${line}\`; run it as \`dpkg-query -W -f '${DPKG_QUERY_FORMAT}'\``,
    );
  }
  return {
    installed: state.charAt(STATE) === INSTALLED && version !== "",
    name,
    needs: [...relations(preDepends), ...relations(depends)],
    provides: relations(provides).flat(),
    version,
  };
};

/** The installed packages of `dpkg-query`'s output, by name. */
const installedOf = (output: string): Record<string, Entry> => {
  const found: Record<string, Entry> = {};
  const lines = output.split("\n").filter((line) => line.trim() !== "");
  for (const entry of lines.map((line) => dpkgLine(line)).filter((line) => line.installed)) {
    const { [entry.name]: before = entry } = found;
    if (before.version !== entry.version) {
      throw new RefusalError(
        `\`dpkg-query\` lists \`${entry.name}\` at both ${before.version} and ${entry.version}; install one architecture of it`,
      );
    }
    found[entry.name] = before;
  }
  return found;
};

/** Virtual package → the installed packages that provide it, sorted. */
const providersOf = (installed: Readonly<Record<string, Entry>>): Record<string, string[]> => {
  const found: Record<string, string[]> = {};
  for (const entry of Object.values(installed)) {
    for (const virtual of entry.provides) {
      found[virtual] = [...(found[virtual] ?? []), entry.name].toSorted();
    }
  }
  return found;
};

interface Database {
  readonly installed: Readonly<Record<string, Entry>>;
  readonly providers: Readonly<Record<string, readonly string[]>>;
}

/**
 * The installed packages that satisfy one dependency: the first alternative installed under its
 * own name, or else every installed provider of the first alternative that has one. Version
 * constraints are not checked: dpkg checked them when it installed the packages.
 */
const satisfying = (group: readonly string[], database: Database, of: string): string[] => {
  const named = group.find((name) => name in database.installed);
  if (typeof named === "string") {
    return [named];
  }
  for (const name of group) {
    const { [name]: providers = [] } = database.providers;
    if (providers.length > NONE) {
      return [...providers];
    }
  }
  throw new RefusalError(
    `\`${of}\` depends on \`${group.join(" | ")}\`, which nothing installed satisfies: probe again after apt finishes`,
  );
};

/** Every installed package that `name` needs, directly or not, itself included, sorted. */
const closureOf = (name: string, database: Database): string[] => {
  const found = new Set<string>([name]);
  const pending = [name];
  for (let current = pending.pop(); typeof current === "string"; current = pending.pop()) {
    const { needs } = database.installed[current] ?? NO_NEEDS;
    for (const next of needs.flatMap((group) => satisfying(group, database, current))) {
      if (!found.has(next)) {
        found.add(next);
        pending.push(next);
      }
    }
  }
  return [...found].toSorted();
};

/** The installed version of each package of the closures. */
const versionsOf = (
  closures: Readonly<Record<string, readonly string[]>>,
  installed: Readonly<Record<string, Entry>>,
): Record<string, string> => {
  const found: Record<string, string> = {};
  for (const member of Object.values(closures).flat()) {
    const { [member]: entry } = installed;
    if (entry) {
      found[member] = entry.version;
    }
  }
  return found;
};

/**
 * The closure of each wanted package, and the installed version of every package in them, from
 * `dpkg-query -W -f "$DPKG_QUERY_FORMAT"` run after every apt package is installed. A wanted
 * package that is not installed is refused.
 */
export const readAptProbe = (dpkgQuery: string, wanted: readonly AptPackage[]): AptProbe => {
  const installed = installedOf(dpkgQuery);
  const database = { installed, providers: providersOf(installed) };
  const closures: Record<string, string[]> = {};
  for (const { name } of wanted) {
    if (!(name in installed)) {
      throw new RefusalError(
        `apt package \`${name}\` is not installed: install every [[apt]] package before the probe reads them`,
      );
    }
    closures[name] = closureOf(name, database);
  }
  return { closures, packages: versionsOf(closures, installed) };
};

/** `apt:<package>` → installed version, for each package of one package's closure. */
const closureVersions = (probe: Readonly<AptProbe>, name: string): Record<string, string> => {
  const { [name]: closure } = probe.closures;
  if (!closure) {
    throw new RefusalError(
      `the apt probe has no closure of \`${name}\`: probe again with every [[apt]] package`,
    );
  }
  const found: Record<string, string> = {};
  for (const member of closure) {
    const { [member]: version } = probe.packages;
    if (typeof version !== "string") {
      throw new RefusalError(`the apt probe has no version of \`${member}\`: probe again`);
    }
    found[`${APT_KEY_PREFIX}${member}`] = version;
  }
  return found;
};

/**
 * `apt:<package>` → installed version, for every package in the closures of the named packages.
 * A layer's identity holds it, and the layer's job compares it with what its own install gave.
 */
export const aptVersionsOf = (
  probe: Readonly<AptProbe>,
  names: readonly string[],
): Record<string, string> =>
  Object.fromEntries(names.flatMap((name) => Object.entries(closureVersions(probe, name))));
