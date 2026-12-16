// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** The CycloneDX 1.7 JSON document of an SBOM model, and the facts read back from one. */

import {
  type ComponentFacts,
  NO_ASSERTION,
  PROPERTY_PREFIX,
  type SbomBuild,
  type SbomComponent,
  type SbomModel,
  type SbomProperty,
  repositoryPurl,
  serialOf,
  subjectRef,
} from "./common";
import { fieldOf, itemsOf, textAt } from "./json";
import type { FlagsView } from "../recipes/common";

export const CYCLONEDX_FORMAT = "CycloneDX";
export const CYCLONEDX_VERSION = "1.7";
/** CycloneDX's name of the one hash algorithm the pins use. */
export const CYCLONEDX_SHA256 = "SHA-256";
const SCHEMA = "http://cyclonedx.org/schema/bom-1.7.schema.json";
const FIRST_VERSION = 1;
const NONE = 0;

const TYPES = { data: "data", library: "library", tool: "application" } as const;

/** The flags that are lists, each written as one property per flag, in order. */
const FLAG_LISTS = ["cflags", "cxxflags", "ldflags", "rustflags"] as const;

/**
 * The licence: an expression where upstream states one, else a named licence that says none is
 * asserted, since `NOASSERTION` is no SPDX expression.
 */
const licensesOf = (license: string): object[] => {
  if (license === NO_ASSERTION) {
    return [{ license: { acknowledgement: "declared", name: NO_ASSERTION } }];
  }
  return [{ acknowledgement: "declared", expression: license }];
};

/** A key that is left out when its list is empty, as CycloneDX's optional arrays are. */
const unlessEmpty = (key: string, items: readonly unknown[]): Record<string, unknown> => {
  if (items.length === NONE) {
    return {};
  }
  return { [key]: items };
};

/** A key that is left out when it has no text. */
const unlessBlank = (key: string, value = ""): Record<string, string> => {
  if (value === "") {
    return {};
  }
  return { [key]: value };
};

const sha256Of = (content: string): object[] => [{ alg: CYCLONEDX_SHA256, content }];

/** The pedigree of a patched component: each patch, by its file. */
const pedigreeOf = (component: Readonly<SbomComponent>): Record<string, unknown> => {
  if (component.patches.length === NONE) {
    return {};
  }
  const patches = component.patches.map((patch) => ({
    diff: { url: patch.file },
    type: "unofficial",
  }));
  return { pedigree: { patches } };
};

/**
 * A component, with its patches as pedigree: CycloneDX's patch has no hash, so each patch's
 * SHA-256 is one of the component's properties.
 */
const componentOf = (component: Readonly<SbomComponent>): object => {
  const found = {
    "bom-ref": component.ref,
    hashes: sha256Of(component.sha256),
    licenses: licensesOf(component.license),
    manufacturer: { name: component.producer },
    name: component.name,
    purl: component.purl,
    type: TYPES[component.kind],
    version: component.version,
  };
  return Object.assign(
    found,
    unlessBlank("cpe", component.cpe),
    pedigreeOf(component),
    unlessEmpty("properties", component.properties),
  );
};

/** The platform itself, which the document describes. */
const subjectOf = (model: Readonly<SbomModel>): object => {
  const { subject } = model;
  const found = {
    "bom-ref": subjectRef(model),
    manufacturer: { name: model.producer },
    name: subject.name,
    properties: [{ name: `${PROPERTY_PREFIX}variant`, value: subject.variant }],
    purl: repositoryPurl(subject.version),
    type: "framework",
    version: subject.version,
  };
  if (typeof subject.digest === "string") {
    return Object.assign(found, { hashes: sha256Of(subject.digest) });
  }
  return found;
};

const metadataOf = (model: Readonly<SbomModel>): object => ({
  authors: [{ name: model.author }],
  component: subjectOf(model),
  lifecycles: [{ phase: model.generationContext }],
  timestamp: model.timestamp,
  tools: {
    components: [
      {
        name: model.tool.name,
        purl: repositoryPurl(model.tool.version),
        type: "application",
        version: model.tool.version,
      },
    ],
  },
});

/** The flags a build compiled with, one property per flag and per variable. */
const flagProperties = (flags: FlagsView): SbomProperty[] => {
  const lists = FLAG_LISTS.flatMap((list) =>
    flags[list].map((value) => ({ name: `${PROPERTY_PREFIX}${list}`, value })),
  );
  const variables = Object.entries(flags.env).map(
    ([variable, value]: readonly [string, string]) => ({
      name: `${PROPERTY_PREFIX}env:${variable}`,
      value,
    }),
  );
  return [...lists, ...variables];
};

/**
 * The environment a build ran in, one property per key of its layer record: the Windows
 * toolset, SDK and compiler, the container, Xcode, and the build tools and their checksums.
 */
const environmentProperties = (environment: Readonly<Record<string, string>>): SbomProperty[] =>
  Object.keys(environment)
    .toSorted()
    .map((key) => ({
      name: `${PROPERTY_PREFIX}environment:${key}`,
      value: environment[key] ?? "",
    }));

/** The task that built one component, with the options it was configured with. */
const taskOf = (component: Readonly<SbomComponent>): object => {
  const options = component.options.map((value) => ({ name: `${PROPERTY_PREFIX}option`, value }));
  const found = {
    "bom-ref": `task:${component.ref}`,
    name: `build ${component.ref}`,
    outputs: [{ resource: { ref: component.ref }, type: "artifact" }],
    taskTypes: ["build"],
    uid: component.ref,
  };
  return Object.assign(found, unlessEmpty("properties", options));
};

/** The layer archive a build packed, which ships what it built, with its SHA-256. */
const archiveOutputOf = (build: Readonly<SbomBuild>): object => ({
  resource: {
    externalReference: {
      hashes: sha256Of(build.archive.sha256),
      type: "distribution",
      url: build.archive.file,
    },
  },
  type: "artifact",
});

/**
 * The workflow of one layer's build: the archive it packed, its flags and environment, and one
 * task per component.
 */
const workflowOf = (build: Readonly<SbomBuild>, built: readonly SbomComponent[]): object => {
  const found = {
    "bom-ref": `workflow:${build.ref}`,
    name: `build ${build.ref}`,
    outputs: [archiveOutputOf(build)],
    taskTypes: ["build"],
    uid: build.identity,
  };
  const properties = [...flagProperties(build.flags), ...environmentProperties(build.environment)];
  const tasks = built.map((component) => taskOf(component));
  return Object.assign(found, unlessEmpty("properties", properties), unlessEmpty("tasks", tasks));
};

/**
 * How one layer was built: the apt packages its container installed, as components of the
 * formula, and the workflow.
 */
const formulaOf = (build: Readonly<SbomBuild>, components: readonly SbomComponent[]): object => {
  const built = components.filter((component) => build.components.includes(component.ref));
  const packages = build.packages.map((entry) => ({
    "bom-ref": `build:${build.ref}/${entry.name}`,
    name: entry.name,
    purl: entry.purl,
    type: "application",
    version: entry.version,
  }));
  const found = { "bom-ref": `build:${build.ref}`, workflows: [workflowOf(build, built)] };
  return Object.assign(found, unlessEmpty("components", packages));
};

/** A VEX statement that a feature left out of a component cannot affect it. */
const omittedStatement = (component: Readonly<SbomComponent>, feature: string): object => ({
  affects: [{ ref: component.ref }],
  analysis: {
    detail: `${component.name} is built without ${feature}.`,
    justification: "code_not_present",
    state: "not_affected",
  },
  "bom-ref": `omitted:${component.ref}:${feature}`,
  description: `Vulnerabilities in the ${feature} of ${component.name}.`,
  id: `${PROPERTY_PREFIX}omitted:${component.name}:${feature}`,
});

/**
 * One VEX statement for each feature a component leaves out: no vulnerability in code that is
 * not built can affect it.
 */
const vulnerabilitiesOf = (components: readonly SbomComponent[]): object[] =>
  components.flatMap((component) =>
    component.omitted.map((feature) => omittedStatement(component, feature)),
  );

/** The CycloneDX 1.7 document of a model. */
export const toCycloneDx = (model: Readonly<SbomModel>): object => {
  const found = {
    $schema: SCHEMA,
    bomFormat: CYCLONEDX_FORMAT,
    components: model.components.map((component) => componentOf(component)),
    dependencies: [
      { dependsOn: model.relationships.map(([, part]) => part), ref: subjectRef(model) },
    ],
    formulation: model.builds.map((build) => formulaOf(build, model.components)),
    metadata: metadataOf(model),
    serialNumber: `urn:uuid:${serialOf(model)}`,
    specVersion: CYCLONEDX_VERSION,
    version: FIRST_VERSION,
  };
  return Object.assign(found, unlessEmpty("vulnerabilities", vulnerabilitiesOf(model.components)));
};

/** The licence a CycloneDX component declares: its expression, or its licence's id or name. */
const licenseIn = (component: unknown): string => {
  const [first] = itemsOf(fieldOf(component, "licenses"));
  const expression = textAt(first, "expression");
  if (expression !== "") {
    return expression;
  }
  const license = fieldOf(first, "license");
  return textAt(license, "id") || textAt(license, "name");
};

/** The SHA-256 of a CycloneDX component, or the empty string. */
const sha256In = (component: unknown): string => {
  const hashes = itemsOf(fieldOf(component, "hashes"));
  return textAt(
    hashes.find((hash) => textAt(hash, "alg") === CYCLONEDX_SHA256),
    "content",
  );
};

/** What a CycloneDX document says of each of its components. */
export const cycloneDxFacts = (doc: object): ComponentFacts[] =>
  itemsOf(fieldOf(doc, "components")).map((component) => ({
    license: licenseIn(component),
    name: textAt(component, "name"),
    purl: textAt(component, "purl"),
    ref: textAt(component, "bom-ref"),
    sha256: sha256In(component),
    version: textAt(component, "version"),
  }));
