// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The one record both SBOMs are written from: the components of a variant's layers, read from
 * the pin table and the layers' build records, never by scanning what was built.
 *
 * Usage: bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>
 *
 * It writes `sbom.cdx.json` and `sbom.spdx.json` into `out`, and fails unless both documents hold
 * every element of CISA's minimum elements, agree with each other, and pass their validators.
 */

import { APT_KEY_PREFIX, ENVIRONMENT_KEYS } from "../identity";
import { type Component, type LayerName, type Patch, readPins } from "../pins";
import { ENABLED_KINDS, type EnabledKind } from "../components";
import { PLATFORMS, variantById } from "../platform";
import {
  PROPERTY_PREFIX,
  type SbomBuild,
  type SbomComponent,
  type SbomModel,
  type SbomPackage,
  type SbomProperty,
  subjectRef,
} from "./common";
import { RefusalError, messageOf, run } from "../lib";
import type { LayerRecord } from "../build-layer";
import { parseArgs } from "node:util";
import process from "node:process";
import { readRecords } from "./records";
import { writeSboms } from "./write";

export type { SbomBuild, SbomComponent, SbomModel, SbomPackage, SbomProperty } from "./common";

/** The SBOM's author, and the platform's producer. */
const AUTHOR = "The zganda project";
const TOOL_NAME = "zganda-platform sbom";
const SUBJECT_NAME = "zganda-platform";

/** The layers whose programs run on the build machine and not in the product. */
const TOOL_LAYERS: ReadonlySet<LayerName> = new Set([
  "toolchain",
  "qt-tools-base",
  "qt-tools-rest",
]);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const ENABLE_OPTION = /^--enable-(?<kind>[a-z]+)=(?<names>.*)$/u;
/** Debian's names of the architectures. */
const DEB_ARCH = { arm64: "arm64", x64: "amd64" } as const;
/** `<image>:<tag>@sha256:<digest>`. */
const CONTAINER = /^(?<image>[^:@]+):(?<tag>[^@]+)@/u;
const NONE = 0;

/** The named groups of a match, none when the text does not match. */
const groupsOf = (pattern: Readonly<RegExp>, text: string): Readonly<Record<string, string>> => {
  const match = pattern.exec(text);
  if (match === null) {
    return {};
  }
  return match.groups ?? {};
};

const isEnabledKind = (kind: string): kind is EnabledKind =>
  ENABLED_KINDS.some((known) => known === kind);

/**
 * The components each `--enable-<kind>=a,b` option enables, by kind. FFmpeg's media libraries
 * report as decodable only what they can also encode, so a decode-only build lists nothing, and
 * consumers read this list instead.
 */
const enabledProperties = (options: readonly string[]): SbomProperty[] =>
  options.flatMap((option) => {
    const { kind = "", names = "" } = groupsOf(ENABLE_OPTION, option);
    if (!isEnabledKind(kind)) {
      return [];
    }
    return [{ name: `${PROPERTY_PREFIX}enabled-${kind}`, value: names }];
  });

/**
 * Each patch's checksum, as `sha256sum` prints it: CycloneDX gives a patch a place for its file
 * but none for a hash.
 */
const patchProperties = (patches: readonly Patch[]): SbomProperty[] =>
  patches.map((patch) => ({
    name: `${PROPERTY_PREFIX}patch-sha256`,
    value: `${patch.sha256}  ${patch.file}`,
  }));

const kindOf = (pin: Readonly<Component>, layer: LayerName): SbomComponent["kind"] => {
  if (pin.build === "data") {
    return "data";
  }
  if (TOOL_LAYERS.has(layer)) {
    return "tool";
  }
  return "library";
};

/** The pin a record's component was built from, which must be at the version recorded. */
const pinOf = (
  pins: readonly Component[],
  layer: LayerName,
  built: Readonly<LayerRecord["components"][number]>,
): Component => {
  const pin = pins.find((entry) => entry.name === built.name);
  if (!pin) {
    throw new RefusalError(
      `layer \`${layer}\` records \`${built.name}\`, which is not in the pin table: give the pins its build used`,
    );
  }
  if (pin.version !== built.version) {
    throw new RefusalError(
      `layer \`${layer}\` built \`${built.name}\` ${built.version}, but the pin is ${pin.version}: give the pins its build used`,
    );
  }
  return pin;
};

const componentOf = (
  record: Readonly<LayerRecord>,
  built: Readonly<LayerRecord["components"][number]>,
  pins: readonly Component[],
): SbomComponent => {
  const pin = pinOf(pins, record.layer, built);
  const found: SbomComponent = {
    kind: kindOf(pin, record.layer),
    layer: record.layer,
    license: pin.license,
    name: built.name,
    omitted: pin.omitted ?? [],
    options: built.options,
    patches: built.patches,
    producer: pin.producer,
    properties: [...enabledProperties(built.options), ...patchProperties(built.patches)],
    purl: pin.purl,
    ref: `${record.layer}/${built.name}@${built.version}`,
    sha256: built.sha256,
    version: built.version,
  };
  if (typeof pin.cpe === "string") {
    return Object.assign(found, { cpe: pin.cpe });
  }
  return found;
};

/** The container a Linux build ran in, as purl's namespace and `distro` qualifier name it. */
const distroOf = (
  record: Readonly<LayerRecord>,
): { readonly name: string; readonly release: string } => {
  const container = record.environment[ENVIRONMENT_KEYS.linuxContainer] ?? "";
  const { image = "", tag = "" } = groupsOf(CONTAINER, container);
  if (image === "" || tag === "") {
    throw new RefusalError(
      `layer \`${record.layer}\` records apt packages but no container image with a tag; rebuild it`,
    );
  }
  return { name: image, release: `${image}-${tag}` };
};

/** Debian's name of the architecture a build ran on. */
const debArchOf = (record: Readonly<LayerRecord>): string => {
  const variant = record.environment[ENVIRONMENT_KEYS.variant] ?? "";
  return DEB_ARCH[PLATFORMS[variantById(variant).platform].arch];
};

/** The apt packages a Linux build installed, each with its installed version, as `pkg:deb`. */
const packagesOf = (record: Readonly<LayerRecord>): SbomPackage[] => {
  const { environment } = record;
  const installed = Object.keys(environment)
    .filter((key) => key.startsWith(APT_KEY_PREFIX))
    .map((key) => ({ name: key.slice(APT_KEY_PREFIX.length), version: environment[key] ?? "" }));
  if (installed.length === NONE) {
    return [];
  }
  const distro = distroOf(record);
  const arch = debArchOf(record);
  return installed.map((entry: Readonly<{ name: string; version: string }>) => ({
    name: entry.name,
    purl: `pkg:deb/${distro.name}/${encodeURIComponent(entry.name)}@${encodeURIComponent(entry.version)}?arch=${arch}&distro=${distro.release}`,
    version: entry.version,
  }));
};

const buildOf = (
  record: Readonly<LayerRecord>,
  components: readonly SbomComponent[],
): SbomBuild => ({
  components: components
    .filter((component) => component.layer === record.layer)
    .map((component) => component.ref),
  environment: Object.fromEntries(
    Object.keys(record.environment)
      .filter((key) => !key.startsWith(APT_KEY_PREFIX))
      .map((key) => [key, record.environment[key] ?? ""] as const),
  ),
  flags: record.flags,
  identity: record.identity,
  layer: record.layer,
  packages: packagesOf(record),
  ref: `${record.layer}@${record.key}`,
});

/** Refuses two components, or two builds, with one ref. */
const checkUnique = (refs: readonly string[]): void => {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref)) {
      throw new RefusalError(`\`${ref}\` is recorded twice; give each layer's record once`);
    }
    seen.add(ref);
  }
};

/**
 * The SBOM of a variant: one component for each pin each layer's record lists, with what the pin
 * says of it and what the record says its build used. A record must come from the same pins.
 */
export const modelFrom = (
  records: readonly LayerRecord[],
  pins: readonly Component[],
  meta: Readonly<{ variant: string; version: string; timestamp: string }>,
): SbomModel => {
  if (!TIMESTAMP.test(meta.timestamp)) {
    throw new RefusalError(
      `timestamp \`${meta.timestamp}\` is not UTC to the second, as YYYY-MM-DDTHH:MM:SSZ`,
    );
  }
  const components = records.flatMap((record) =>
    record.components.map((built) => componentOf(record, built, pins)),
  );
  const builds = records.map((record) => buildOf(record, components));
  checkUnique(components.map((component) => component.ref));
  checkUnique(builds.map((build) => build.ref));
  const subject = { name: SUBJECT_NAME, variant: meta.variant, version: meta.version } as const;
  const whole = subjectRef({ subject });
  return {
    author: AUTHOR,
    builds,
    components,
    generationContext: "build",
    producer: AUTHOR,
    relationships: components.map((component) => [whole, component.ref] as const),
    subject,
    timestamp: meta.timestamp,
    tool: { name: TOOL_NAME, version: meta.version },
  };
};

const USAGE = "usage: bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>";
/** `YYYY-MM-DDTHH:MM:SS`, the part of an ISO 8601 time the SBOM keeps. */
const TIME_START = 0;
const SECONDS_END = 19;
const FIRST_ARGUMENT = 2;
const FAILURE = 1;

/** The current time, to the second. */
const now = (): string => `${new Date().toISOString().slice(TIME_START, SECONDS_END)}Z`;

const main = async (args: readonly string[]): Promise<string> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      out: { type: "string" },
      records: { type: "string" },
      variant: { type: "string" },
    },
  });
  const { out, records, variant } = values;
  if (typeof variant !== "string" || typeof records !== "string" || typeof out !== "string") {
    throw new RefusalError(USAGE);
  }
  const [layerRecords, pins, commit] = await Promise.all([
    readRecords(variant, records),
    readPins("pins", { forBuild: true }),
    run(["git", "rev-parse", "HEAD"]),
  ]);
  const model = modelFrom(layerRecords, pins, {
    timestamp: now(),
    variant,
    version: commit.trim(),
  });
  const paths = await writeSboms(model, out);
  return paths.join("\n");
};

if (import.meta.main) {
  try {
    process.stdout.write(`${await main(process.argv.slice(FIRST_ARGUMENT))}\n`);
  } catch (error) {
    process.stderr.write(`sbom: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
