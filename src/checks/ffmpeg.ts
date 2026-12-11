// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { EnabledLists } from "../components";

/**
 * Checks that an FFmpeg build tree was configured to decode only: no encoder, no muxer, no
 * protocol but local files, no decoder or demuxer but those the pin names and every decoder,
 * demuxer and parser it names, no GPL, non-free or
 * version 3 code, and nothing found on the build machine that the options did not ask for. With `--disable-programs` there is no `ffmpeg` program to print
 * its configuration, so the check reads the two headers `configure` writes.
 */

/** The protocols that read only local data; every other one reaches the network. */
const LOCAL_PROTOCOLS: ReadonlySet<string> = new Set(["file"]);

const CONFIGURATION = /^#define FFMPEG_CONFIGURATION "(?<options>.*)"$/mu;
const ENABLED =
  /^#define CONFIG_(?<name>\w+)_(?<kind>ENCODER|MUXER|PROTOCOL|DECODER|DEMUXER) 1$/gmu;
const ESCAPED = /\\(?<char>["\\])/gu;

/**
 * One option as `configure` records it: unquoted characters, an escaped character, or a quoted
 * run, as often as they follow each other.
 */
const OPTION = /(?:[^\s'\\]+|\\.|'[^']*')+/gu;
const UNQUOTED = /'(?<quoted>[^']*)'|\\(?<escaped>.)/gu;

/**
 * The options `configure` recorded, each as one string. `configure` puts a value with spaces or
 * other special characters in single quotes, and writes a quote inside one as `'\''`.
 */
const optionsOf = (recorded: string): string[] => {
  const options = recorded.replaceAll(ESCAPED, "$<char>").match(OPTION) ?? [];
  return options.map((option) =>
    option.replaceAll(UNQUOTED, (_match: string, quoted?: string, escaped?: string) =>
      String(quoted ?? escaped),
    ),
  );
};

const LICENCE_OPTIONS: readonly string[] = ["--enable-gpl", "--enable-nonfree"];

/** The violations of options read from `config.h`. */
const violationsOf = (options: readonly string[]): string[] => {
  const found = LICENCE_OPTIONS.filter((option) => options.includes(option)).map(
    (option) => `FFmpeg is configured with ${option}: only its LGPL code is built`,
  );
  if (!options.includes("--disable-autodetect")) {
    found.push(
      "FFmpeg is configured without --disable-autodetect: it would use whatever libraries the build machine has",
    );
  }
  return found;
};

/** The violations of the options `configure` recorded in `config.h`. */
const optionViolations = (configH: string): string[] => {
  const match = CONFIGURATION.exec(configH);
  if (!match) {
    return ["config.h has no FFMPEG_CONFIGURATION line: it is not FFmpeg's, or not complete"];
  }
  const { options = "" } = match.groups ?? {};
  return violationsOf(optionsOf(options));
};

/**
 * `config.h`'s switches for code under other licences: GPL, non-free, and the (L)GPL version 3
 * parts. Each is off in an LGPL 2.1 build, whatever the recorded options say.
 */
const LICENCE_SWITCHES = /^#define CONFIG_(?<name>GPL|NONFREE|VERSION3) 1$/gmu;

/** The violations among the licence switches `config.h` turns on. */
const licenceViolations = (configH: string): string[] => {
  const found: string[] = [];
  for (const { groups } of configH.matchAll(LICENCE_SWITCHES)) {
    const { name = "" } = groups ?? {};
    found.push(`config.h turns on CONFIG_${name}: only FFmpeg's LGPL 2.1 code is built`);
  }
  return found;
};

/** The kinds of component that only the pin's lists may turn on, by `config_components.h`'s name. */
const LISTED: Readonly<Record<string, "decoder" | "demuxer">> = {
  DECODER: "decoder",
  DEMUXER: "demuxer",
};

/** The violation of a decoder or demuxer, if the pin does not name it. */
const listedViolation = (
  kind: "decoder" | "demuxer",
  name: string,
  allowed: EnabledLists,
): string[] => {
  if ((allowed[kind] ?? []).includes(name)) {
    return [];
  }
  return [`FFmpeg enables the ${name} ${kind}, which the pin does not name`];
};

/** The violation of one component `config_components.h` turns on, if it is one. */
const componentViolation = (kind: string, name: string, allowed: EnabledLists): string[] => {
  const listed = LISTED[kind];
  if (listed) {
    return listedViolation(listed, name, allowed);
  }
  if (kind !== "PROTOCOL") {
    return [`FFmpeg enables the ${name} ${kind.toLowerCase()}: the build decodes only`];
  }
  if (LOCAL_PROTOCOLS.has(name)) {
    return [];
  }
  return [`FFmpeg enables the ${name} protocol: only local files may be read`];
};

/** The violations among the components `config_components.h` turns on. */
const componentViolations = (configComponentsH: string, allowed: EnabledLists): string[] => {
  const found: string[] = [];
  for (const { groups } of configComponentsH.matchAll(ENABLED)) {
    const { kind = "", name = "" } = groups ?? {};
    found.push(...componentViolation(kind, name.toLowerCase(), allowed));
  }
  return found;
};

const TURNED_ON = /^#define CONFIG_(?<name>\w+) 1$/gmu;

/**
 * The kinds whose every listed name must be on. Hardware decoders are left out: configure keeps
 * only those of the platform's API, so most of the list is off on any one platform.
 */
const REQUIRED_KINDS = ["decoder", "demuxer", "parser"] as const;

/**
 * The names in the pin's lists that `config_components.h` does not turn on: a misspelled name,
 * which configure only warns about, or one whose dependencies are not met.
 */
const missingViolations = (configComponentsH: string, allowed: EnabledLists): string[] => {
  const on = new Set<string>();
  for (const { groups } of configComponentsH.matchAll(TURNED_ON)) {
    const { name = "" } = groups ?? {};
    on.add(name);
  }
  return REQUIRED_KINDS.flatMap((kind) =>
    (allowed[kind] ?? [])
      .filter((name) => !on.has(`${name}_${kind}`.toUpperCase()))
      .map((name) => `the pin names the ${name} ${kind}, but configure did not turn it on`),
  );
};

/**
 * Every way in which the configuration of an FFmpeg build tree breaks the rules of a decode-only
 * build, given its `config.h` and `config_components.h` and the decoders and demuxers its pin
 * enables; none for an approved configuration.
 */
export const checkFfmpegConfig = (
  configH: string,
  configComponentsH: string,
  allowed: EnabledLists,
): string[] => [
  ...optionViolations(configH),
  ...licenceViolations(configH),
  ...componentViolations(configComponentsH, allowed),
  ...missingViolations(configComponentsH, allowed),
];
