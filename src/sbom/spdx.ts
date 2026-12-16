// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The SPDX 3.0.1 JSON-LD document of an SBOM model. */

import {
  NO_ASSERTION,
  PROPERTY_PREFIX,
  REPOSITORY,
  type SbomBuild,
  type SbomComponent,
  type SbomModel,
  type SbomProperty,
  repositoryPurl,
  serialOf,
} from "./common";
import { SPDX_CONTEXT, SPDX_NO_ASSERTION, SPDX_SHA256, componentIdOf } from "./spdx-read";
import { textAt } from "./json";

export const SPDX_VERSION = "3.0.1";
const CREATION_INFO = "_:creationinfo";
const PROFILES = ["core", "software", "simpleLicensing", "build"];
/** What a build of the platform is: its steps are those this repository's documentation gives. */
const BUILD_TYPE = `https://github.com/${REPOSITORY}/blob/main/docs/SBOM.md`;

const PURPOSES = { data: "data", library: "library", tool: "application" } as const;

/** The flags that are lists. */
const FLAG_LISTS = ["cflags", "cxxflags", "ldflags", "rustflags"] as const;

/** The IRIs of a document's elements, all below one made from its serial number. */
interface Ids {
  readonly base: string;
  readonly of: (kind: string, name: string) => string;
}

/** A relationship: from an element, of a type, to others. */
type Link = readonly [string, string, readonly string[]];

const idsOf = (serial: string): Ids => {
  const base = `https://github.com/${REPOSITORY}/sbom/${serial}`;
  return {
    base,
    of: (kind: string, name: string): string => {
      if (kind === "component") {
        return componentIdOf(base, name);
      }
      return `${base}/${kind}/${encodeURIComponent(name)}`;
    },
  };
};

/** The fields every element has. */
const element = (type: string, spdxId: string): Record<string, unknown> => ({
  creationInfo: CREATION_INFO,
  spdxId,
  type,
});

const organization = (ids: Ids, name: string): object =>
  Object.assign(element("Organization", ids.of("agent", name)), { name });

/** A component's CPE, as an external identifier, where it has one. */
const cpeOf = (component: Readonly<SbomComponent>): Record<string, unknown> => {
  if (typeof component.cpe !== "string") {
    return {};
  }
  const identifier = { externalIdentifierType: "cpe23", identifier: component.cpe };
  return { externalIdentifier: [Object.assign(identifier, { type: "ExternalIdentifier" })] };
};

const packageOf = (ids: Ids, component: Readonly<SbomComponent>): object =>
  Object.assign(element("software_Package", ids.of("component", component.ref)), cpeOf(component), {
    name: component.name,
    originatedBy: [ids.of("agent", component.producer)],
    software_packageUrl: component.purl,
    software_packageVersion: component.version,
    software_primaryPurpose: PURPOSES[component.kind],
    verifiedUsing: [{ algorithm: SPDX_SHA256, hashValue: component.sha256, type: "Hash" }],
  });

/** One relationship element for each link, numbered in the order they are given. */
const relationshipsOf = (ids: Ids, links: readonly Link[]): object[] =>
  links.map(([from, relationshipType, to], index) => {
    const spdxId = ids.of("relationship", String(index));
    return Object.assign(element("Relationship", spdxId), { from, relationshipType, to });
  });

const licenseIdOf = (ids: Ids, license: string): string => {
  if (license === NO_ASSERTION) {
    return SPDX_NO_ASSERTION;
  }
  return ids.of("license", license);
};

const entry = (key: string, value: string): object => ({ key, type: "DictionaryEntry", value });

/** The environment of a build, the apt packages its container installed each as its purl. */
const environmentOf = (build: Readonly<SbomBuild>): object[] => {
  const keys = Object.keys(build.environment).toSorted();
  return [
    ...keys.map((key) => entry(key, build.environment[key] ?? "")),
    ...build.packages.map((found) => entry(`package:${found.name}`, found.purl)),
  ];
};

/** The flags of a build, and the options of each component it built. */
const parametersOf = (
  build: Readonly<SbomBuild>,
  components: readonly SbomComponent[],
): object[] => {
  const flags = FLAG_LISTS.map((list) => entry(list, JSON.stringify(build.flags[list])));
  const variables = Object.entries(build.flags.env).map(
    ([variable, value]: readonly [string, string]) => entry(`env:${variable}`, value),
  );
  const options = components
    .filter((component) => build.components.includes(component.ref))
    .map((component) => entry(`options:${component.ref}`, JSON.stringify(component.options)));
  return [...flags, ...variables, ...options];
};

/** One layer's build, with its parameters and environment. */
const buildOf = (
  ids: Ids,
  build: Readonly<SbomBuild>,
  components: readonly SbomComponent[],
): object =>
  Object.assign(element("build_Build", ids.of("build", build.ref)), {
    build_buildId: build.identity,
    build_buildType: BUILD_TYPE,
    build_environment: environmentOf(build),
    build_parameter: parametersOf(build, components),
    name: `build ${build.ref}`,
  });

/** The layer archive a build packed, which ships what it built, with its SHA-256. */
const archiveOf = (ids: Ids, build: Readonly<SbomBuild>): object =>
  Object.assign(element("software_File", ids.of("archive", build.ref)), {
    name: build.archive.file,
    software_primaryPurpose: "archive",
    verifiedUsing: [{ algorithm: SPDX_SHA256, hashValue: build.archive.sha256, type: "Hash" }],
  });

/** A property, and the element it is of. */
interface Annotated {
  readonly subject: string;
  readonly property: SbomProperty;
}

/** A property of an element, as an annotation of it: `<name>=<value>`. */
const annotationOf = (ids: Ids, annotated: Annotated, index: number): object => {
  const spdxId = ids.of("annotation", String(index));
  return Object.assign(element("Annotation", spdxId), {
    annotationType: "other",
    statement: `${annotated.property.name}=${annotated.property.value}`,
    subject: annotated.subject,
  });
};

/** The variant of the platform, and each property of each component, as annotations. */
const annotationsOf = (ids: Ids, model: Readonly<SbomModel>): object[] => {
  const variant = { name: `${PROPERTY_PREFIX}variant`, value: model.subject.variant };
  const annotated: Annotated[] = [
    { property: variant, subject: ids.of("platform", model.subject.name) },
    ...model.components.flatMap((component) =>
      component.properties.map((property) => ({
        property,
        subject: ids.of("component", component.ref),
      })),
    ),
  ];
  return annotated.map((found: Annotated, index) => annotationOf(ids, found, index));
};

/** The relationships of a model: what contains what, licences, and what each build produced. */
const linksOf = (ids: Ids, model: Readonly<SbomModel>): Link[] => {
  const contains: Link = [
    ids.of("platform", model.subject.name),
    "contains",
    model.relationships.map(([, part]) => ids.of("component", part)),
  ];
  const licensed = model.components.map((component): Link => [
    ids.of("component", component.ref),
    "hasDeclaredLicense",
    [licenseIdOf(ids, component.license)],
  ]);
  const built = model.builds.map((build): Link => [
    ids.of("build", build.ref),
    "hasOutput",
    [ids.of("archive", build.ref), ...build.components.map((ref) => ids.of("component", ref))],
  ]);
  return [contains, ...licensed, ...built];
};

/** The agents, the tool and the licence expressions the packages name. */
const namedOf = (ids: Ids, model: Readonly<SbomModel>): object[] => {
  const producers = new Set([model.author, ...model.components.map((found) => found.producer)]);
  const licenses = new Set(model.components.map((component) => component.license));
  licenses.delete(NO_ASSERTION);
  const identifier = {
    externalIdentifierType: "packageUrl",
    identifier: repositoryPurl(model.tool.version),
    type: "ExternalIdentifier",
  };
  return [
    ...[...producers].map((name) => organization(ids, name)),
    Object.assign(element("Tool", ids.of("tool", model.tool.name)), {
      externalIdentifier: [identifier],
      name: model.tool.name,
    }),
    ...[...licenses].map((license) =>
      Object.assign(element("simplelicensing_LicenseExpression", ids.of("license", license)), {
        simplelicensing_licenseExpression: license,
      }),
    ),
  ];
};

/** The platform itself, the root of the SBOM. */
const subjectOf = (ids: Ids, model: Readonly<SbomModel>): object =>
  Object.assign(element("software_Package", ids.of("platform", model.subject.name)), {
    name: model.subject.name,
    originatedBy: [ids.of("agent", model.producer)],
    software_packageUrl: repositoryPurl(model.subject.version),
    software_packageVersion: model.subject.version,
    software_primaryPurpose: "framework",
  });

const creationInfoOf = (ids: Ids, model: Readonly<SbomModel>): object => ({
  "@id": CREATION_INFO,
  created: model.timestamp,
  createdBy: [ids.of("agent", model.author)],
  createdUsing: [ids.of("tool", model.tool.name)],
  specVersion: SPDX_VERSION,
  type: "CreationInfo",
});

/** The SPDX 3.0.1 JSON-LD document of a model. */
export const toSpdx = (model: Readonly<SbomModel>): object => {
  const serial = serialOf(model);
  const ids = idsOf(serial);
  const elements: object[] = [
    ...namedOf(ids, model),
    subjectOf(ids, model),
    ...model.components.map((component) => packageOf(ids, component)),
    ...relationshipsOf(ids, linksOf(ids, model)),
    ...model.builds.map((build) => buildOf(ids, build, model.components)),
    ...model.builds.map((build) => archiveOf(ids, build)),
    ...annotationsOf(ids, model),
  ];
  const elementIds = elements.map((found) => textAt(found, "spdxId"));
  const sbomId = `${ids.base}/sbom`;
  const sbom = Object.assign(element("software_Sbom", sbomId), {
    element: elementIds,
    profileConformance: PROFILES,
    rootElement: [ids.of("platform", model.subject.name)],
    software_sbomType: [model.generationContext],
  });
  const doc = Object.assign(element("SpdxDocument", `urn:uuid:${serial}`), {
    element: [sbomId, ...elementIds],
    name: `${model.subject.name} ${model.subject.variant} ${model.subject.version}`,
    profileConformance: PROFILES,
    rootElement: [sbomId],
  });
  return {
    "@context": SPDX_CONTEXT,
    "@graph": [creationInfoOf(ids, model), ...elements, sbom, doc],
  };
};
