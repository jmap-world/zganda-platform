// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The components of one layer's record, with what the pins say of each. */

import type { Component, Patch } from "../pins";
import { ENABLED_KINDS, type EnabledKind } from "../components";
import { PROPERTY_PREFIX, type SbomComponent, type SbomProperty } from "./common";
import type { LayerRecord } from "../build-layer";
import { RefusalError } from "../lib";
import { layerNamed } from "../layers";

type Built = Readonly<LayerRecord["components"][number]>;

const ENABLE_OPTION = /^--enable-(?<kind>[a-z]+)=(?<names>.*)$/u;

/**
 * The kind of a layer's components, by the layer's scope: a layer built once per platform holds
 * what runs on the build machine (the toolchain, the host's Qt), a layer of every platform holds
 * fetched files, and a variant's layers hold what is linked into the product.
 */
const KINDS = { all: "data", platform: "tool", variant: "library" } as const;

/** The named groups of a match, none when the text does not match. */
const groupsOf = (pattern: Readonly<RegExp>, text: string): Readonly<Record<string, string>> => {
  const match = pattern.exec(text);
  if (match === null) {
    return {};
  }
  return match.groups ?? {};
};

/** `ENABLED_KINDS` as plain strings, so that any string can be looked up in it. */
const KNOWN_KINDS: readonly string[] = ENABLED_KINDS;

const isEnabledKind = (kind: string): kind is EnabledKind => KNOWN_KINDS.includes(kind);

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

/** The pin a record's component was built from, which must be at the version recorded. */
const pinOf = (
  pins: readonly Component[],
  record: Readonly<LayerRecord>,
  built: Built,
): Component => {
  const pin = pins.find((entry) => entry.name === built.name);
  if (!pin) {
    throw new RefusalError(
      `layer \`${record.layer}\` records \`${built.name}\`, which is not in the pin table: give the pins its build used`,
    );
  }
  if (pin.version !== built.version) {
    throw new RefusalError(
      `layer \`${record.layer}\` built \`${built.name}\` ${built.version}, but the pin is ${pin.version}: give the pins its build used`,
    );
  }
  return pin;
};

/** The fields a pin gives a component, its CPE where it has one. */
const fromPin = (
  pin: Readonly<Component>,
): Pick<SbomComponent, "cpe" | "license" | "producer" | "purl"> => {
  const found = { license: pin.license, producer: pin.producer, purl: pin.purl };
  if (typeof pin.cpe === "string") {
    return Object.assign(found, { cpe: pin.cpe });
  }
  return found;
};

const componentOf = (
  record: Readonly<LayerRecord>,
  built: Built,
  pin: Readonly<Component>,
): SbomComponent =>
  Object.assign(fromPin(pin), {
    kind: KINDS[layerNamed(record.layer).scope],
    layer: record.layer,
    name: built.name,
    omitted: pin.omitted ?? [],
    options: built.options,
    patches: built.patches,
    properties: [...enabledProperties(built.options), ...patchProperties(built.patches)],
    ref: `${record.layer}/${built.name}@${built.version}`,
    sha256: built.sha256,
    version: built.version,
  });

/** The components a layer's record lists, each refused unless the pins hold it at its version. */
export const componentsOf = (
  record: Readonly<LayerRecord>,
  pins: readonly Component[],
): SbomComponent[] =>
  record.components.flatMap((built) => {
    const pin = pinOf(pins, record, built);
    return [componentOf(record, built, pin)];
  });
