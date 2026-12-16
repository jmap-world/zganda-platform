// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The record both SBOMs are written from, and the names the two writers share. */

import type { LayerName, Patch } from "../pins";
import { CryptoHasher } from "bun";
import type { FlagsView } from "../recipes/common";

/** A name and value that neither format has a field of its own for. */
export interface SbomProperty {
  readonly name: string;
  readonly value: string;
}

export interface SbomComponent {
  /** `<layer>/<name>@<version>`: a component built in two layers, as qtbase is, is listed twice. */
  readonly ref: string;
  readonly name: string;
  readonly version: string;
  readonly producer: string;
  /** An SPDX licence expression, or `NOASSERTION` when upstream states none for the whole. */
  readonly license: string;
  readonly purl: string;
  readonly cpe?: string;
  /**
   * The SHA-256 of the archive the build fetched for the component: its source, or for LLVM on
   * each platform the release's binary archive. The layer archive that ships the component is
   * hashed on its build.
   */
  readonly sha256: string;
  /** A tool runs on the build machine; data is fetched and installed, not compiled. */
  readonly kind: "library" | "data" | "tool";
  readonly layer: LayerName;
  readonly patches: readonly Patch[];
  readonly options: readonly string[];
  /** The features left out of the build, which no vulnerability in them can reach. */
  readonly omitted: readonly string[];
  readonly properties: readonly SbomProperty[];
}

/** A package of the build environment, installed where the build ran and never packed. */
export interface SbomPackage {
  readonly name: string;
  readonly version: string;
  readonly purl: string;
}

/** One layer's build: what it ran with, the components it produced, and the archive it packed. */
export interface SbomBuild {
  /** `<layer>@<key>`. */
  readonly ref: string;
  /** The layer's archive, which ships the components the build produced, and its SHA-256. */
  readonly archive: { readonly file: string; readonly sha256: string };
  readonly layer: LayerName;
  readonly identity: string;
  /** The refs of the components the build produced. */
  readonly components: readonly string[];
  readonly flags: FlagsView;
  /** The build's environment, by the keys of the layer record, its packages apart. */
  readonly environment: Readonly<Record<string, string>>;
  readonly packages: readonly SbomPackage[];
}

export interface SbomModel {
  readonly subject: {
    readonly name: "zganda-platform";
    readonly variant: string;
    readonly version: string;
    readonly digest?: string;
  };
  readonly author: string;
  readonly producer: string;
  /** UTC, to the second, as `YYYY-MM-DDTHH:MM:SSZ`: the one form both formats accept. */
  readonly timestamp: string;
  readonly tool: { readonly name: string; readonly version: string };
  readonly generationContext: "build";
  readonly components: readonly SbomComponent[];
  /** `[whole, part]`: the first contains the second. */
  readonly relationships: readonly (readonly [string, string])[];
  readonly builds: readonly SbomBuild[];
}

const UUID_START = 0;
/** A UUID's 32 digits and four hyphens. */
const UUID_LENGTH = 36;

/** The repository that builds the platform and writes its SBOMs. */
export const REPOSITORY = "jmap-world/zganda-platform";

/** The prefix of every property name, so that a consumer can tell ours from others. */
export const PROPERTY_PREFIX = "zganda-platform:";

/** The licence of a component whose upstream states none for the whole. */
export const NO_ASSERTION = "NOASSERTION";

/** The file a layer's archive is packed into, as the build names it. */
export const archiveName = (layer: LayerName, key: string): string => `${layer}-${key}.tar.gz`;

/** The ref of the platform itself, which contains every component. */
export const subjectRef = (model: Readonly<Pick<SbomModel, "subject">>): string =>
  `${model.subject.name}/${model.subject.variant}@${model.subject.version}`;

/** The purl of the repository at a version. */
export const repositoryPurl = (version: string): string =>
  `pkg:github/${REPOSITORY}@${encodeURIComponent(version)}`;

/** What both formats must say alike of each component. */
export interface ComponentFacts {
  readonly ref: string;
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
  readonly license: string;
  readonly purl: string;
}

/**
 * The first 32 hexadecimal digits of a hash, as a UUID of RFC 9562's version 8, which is made in
 * a way of its own: the thirteenth digit is the version, and the seventeenth the variant, `8`.
 */
const UUID_FROM_HEX =
  /^(?<first>[0-9a-f]{8})(?<second>[0-9a-f]{4})[0-9a-f](?<third>[0-9a-f]{3})[0-9a-f](?<fourth>[0-9a-f]{3})(?<last>[0-9a-f]{12})/u;

/**
 * The serial number of both documents, a UUID made from the model's SHA-256: the two documents of
 * one model share it, and any change to what the SBOM says, its timestamp included, gives another.
 */
export const serialOf = (model: Readonly<SbomModel>): string =>
  new CryptoHasher("sha256")
    .update(JSON.stringify(model))
    .digest("hex")
    .replace(UUID_FROM_HEX, "$<first>-$<second>-8$<third>-8$<fourth>-$<last>")
    .slice(UUID_START, UUID_LENGTH);
