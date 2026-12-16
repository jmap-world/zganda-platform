// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The data fields of CISA's 2026 Minimum Elements for a Software Bill of Materials, and a check
 * that an SBOM holds each. docs/SBOM.md maps each element to its field in each format.
 */

import { CYCLONEDX_FORMAT, CYCLONEDX_SHA256 } from "./cyclonedx";
import {
  componentPackages,
  elementWithId,
  elementsOfType,
  spdxLicenseOf,
  spdxRefOf,
} from "./spdx-read";
import { fieldOf, itemsOf, textAt, textOf } from "./json";

/**
 * Where an element is: in the document's metadata, in each component, or outside the document.
 * The author's signature is outside: it is the attestation signed for the document.
 */
export type ElementScope = "document" | "component" | "outside";

/**
 * The elements of CISA's Appendix A, grouped: the SBOM's metadata first, then each component's.
 * Appendix A itself lists them alphabetically, the component's first.
 */
export const CISA_ELEMENTS = [
  { name: "SBOM Author", scope: "document" },
  { name: "SBOM Author Signature", scope: "outside" },
  { name: "SBOM Data Format Name", scope: "document" },
  { name: "SBOM Data Format Version", scope: "document" },
  { name: "SBOM Generation Context", scope: "document" },
  { name: "SBOM Timestamp", scope: "document" },
  { name: "SBOM Tool Name", scope: "document" },
  { name: "SBOM Tool Version", scope: "document" },
  { name: "SBOM Version", scope: "document" },
  { name: "Component Producer", scope: "component" },
  { name: "Component Name", scope: "component" },
  { name: "Component Version", scope: "component" },
  { name: "Component Identifiers", scope: "component" },
  { name: "Component Hash Value", scope: "component" },
  { name: "Component Hash Algorithm", scope: "component" },
  { name: "Component License", scope: "component" },
  { name: "Component Dependency Relationship", scope: "component" },
] as const satisfies readonly { readonly name: string; readonly scope: ElementScope }[];

type ElementName = (typeof CISA_ELEMENTS)[number]["name"];
type DocumentElement = Extract<(typeof CISA_ELEMENTS)[number], { scope: "document" }>["name"];
type ComponentElement = Extract<(typeof CISA_ELEMENTS)[number], { scope: "component" }>["name"];

/** How one format holds the elements: a test of the document, and one of each component. */
interface FormatChecks {
  readonly document: Readonly<Record<DocumentElement, (doc: object) => boolean>>;
  readonly components: (
    doc: object,
  ) => readonly { readonly ref: string; readonly value: unknown }[];
  readonly component: Readonly<Record<ComponentElement, (value: unknown, doc: object) => boolean>>;
}

const NONE = 0;
const DEPENDENCY_TYPES = new Set(["contains", "dependsOn"]);
/** A purl with a version: `pkg:<type>/<name>@<version>`. */
const VERSIONED_PURL = /^pkg:[^@]+@[^@?#]+/u;

const filled = (value: string): boolean => value !== "";

/** Whether some item of a list has the field filled. */
const someFilled = (items: readonly unknown[], key: string): boolean =>
  items.some((item) => filled(textAt(item, key)));

/** Whether a list is not empty and every item has the field filled. */
const allFilled = (items: readonly unknown[], key: string): boolean =>
  items.length > NONE && items.every((item) => filled(textAt(item, key)));

const metadataOf = (doc: object): unknown => fieldOf(doc, "metadata");
const toolsOf = (doc: object): readonly unknown[] => {
  const tools = fieldOf(metadataOf(doc), "tools");
  return itemsOf(fieldOf(tools, "components"));
};
const listOf = (value: unknown, key: string): readonly unknown[] => itemsOf(fieldOf(value, key));
const hashesOf = (value: unknown): readonly unknown[] => listOf(value, "hashes");

/** The text of each item of a list. */
const textsAt = (value: unknown, key: string): string[] =>
  itemsOf(fieldOf(value, key)).map((item) => textOf(item));

/** The bom-refs the dependency graph names, as a component or as one depended on. */
const inDependencies = (doc: object): Set<string> => {
  const dependencies = itemsOf(fieldOf(doc, "dependencies"));
  const refs = dependencies.flatMap((dependency) => textsAt(dependency, "dependsOn"));
  for (const dependency of dependencies) {
    refs.push(textAt(dependency, "ref"));
  }
  return new Set(refs);
};

const CYCLONEDX: FormatChecks = {
  component: {
    "Component Dependency Relationship": (value, doc) =>
      inDependencies(doc).has(textAt(value, "bom-ref")),
    "Component Hash Algorithm": (value) =>
      hashesOf(value).some((hash) => textAt(hash, "alg") === CYCLONEDX_SHA256),
    "Component Hash Value": (value) => someFilled(hashesOf(value), "content"),
    "Component Identifiers": (value) =>
      filled(textAt(value, "purl")) || filled(textAt(value, "cpe")),
    "Component License": (value) =>
      itemsOf(fieldOf(value, "licenses")).some(
        (license) =>
          filled(textAt(license, "expression")) ||
          filled(textAt(fieldOf(license, "license"), "id")) ||
          filled(textAt(fieldOf(license, "license"), "name")),
      ),
    "Component Name": (value) => filled(textAt(value, "name")),
    "Component Producer": (value) => filled(textAt(fieldOf(value, "manufacturer"), "name")),
    "Component Version": (value) => filled(textAt(value, "version")),
  },
  components: (doc) =>
    itemsOf(fieldOf(doc, "components")).map((value) => ({
      ref: textAt(value, "bom-ref"),
      value,
    })),
  document: {
    "SBOM Author": (doc) => someFilled(listOf(metadataOf(doc), "authors"), "name"),
    "SBOM Data Format Name": (doc) => textAt(doc, "bomFormat") === CYCLONEDX_FORMAT,
    "SBOM Data Format Version": (doc) => filled(textAt(doc, "specVersion")),
    "SBOM Generation Context": (doc) => someFilled(listOf(metadataOf(doc), "lifecycles"), "phase"),
    "SBOM Timestamp": (doc) => filled(textAt(metadataOf(doc), "timestamp")),
    "SBOM Tool Name": (doc) => allFilled(toolsOf(doc), "name"),
    "SBOM Tool Version": (doc) => allFilled(toolsOf(doc), "version"),
    "SBOM Version": (doc) => filled(textAt(doc, "serialNumber")),
  },
};

/** The creation information of an SPDX document's elements. */
const creationOf = (doc: object): readonly unknown[] => elementsOfType(doc, "CreationInfo");

/** The elements a field of every creation information names, which must be one at least. */
const createdWith = (doc: object, key: string): unknown[] => {
  const named = creationOf(doc).map((info) =>
    textsAt(info, key).map((spdxId) => elementWithId(doc, spdxId)),
  );
  if (named.length === NONE || named.some((found: readonly unknown[]) => found.length === NONE)) {
    return [];
  }
  return named.flat();
};

/** Whether every creation information has the field filled. */
const everyCreation = (doc: object, key: string): boolean => allFilled(creationOf(doc), key);

/** Whether a tool's package URL names its version. */
const hasVersionedPurl = (tool: unknown): boolean =>
  itemsOf(fieldOf(tool, "externalIdentifier")).some(
    (identifier) =>
      textAt(identifier, "externalIdentifierType") === "packageUrl" &&
      VERSIONED_PURL.test(textAt(identifier, "identifier")),
  );

/** The IRIs that a relationship of dependency or containment links. */
const linked = (doc: object): Set<string> => {
  const relationships = elementsOfType(doc, "Relationship").filter((found) =>
    DEPENDENCY_TYPES.has(textAt(found, "relationshipType")),
  );
  const ends = new Set(relationships.flatMap((found) => textsAt(found, "to")));
  for (const found of relationships) {
    ends.add(textAt(found, "from"));
  }
  return ends;
};

const verifiersOf = (value: unknown): readonly unknown[] =>
  itemsOf(fieldOf(value, "verifiedUsing"));

const SPDX: FormatChecks = {
  component: {
    "Component Dependency Relationship": (value, doc) => linked(doc).has(textAt(value, "spdxId")),
    "Component Hash Algorithm": (value) => someFilled(verifiersOf(value), "algorithm"),
    "Component Hash Value": (value) => someFilled(verifiersOf(value), "hashValue"),
    "Component Identifiers": (value) =>
      filled(textAt(value, "software_packageUrl")) ||
      someFilled(itemsOf(fieldOf(value, "externalIdentifier")), "identifier"),
    "Component License": (value, doc) => filled(spdxLicenseOf(doc, textAt(value, "spdxId"))),
    "Component Name": (value) => filled(textAt(value, "name")),
    "Component Producer": (value, doc) =>
      textsAt(value, "originatedBy").some((spdxId) => {
        const agent = elementWithId(doc, spdxId);
        return filled(textAt(agent, "name"));
      }),
    "Component Version": (value) => filled(textAt(value, "software_packageVersion")),
  },
  components: (doc) =>
    componentPackages(doc).map((value) => {
      const spdxId = textAt(value, "spdxId");
      return { ref: spdxRefOf(spdxId) || spdxId, value };
    }),
  document: {
    "SBOM Author": (doc) => allFilled(createdWith(doc, "createdBy"), "name"),
    "SBOM Data Format Name": (doc) =>
      textOf(fieldOf(doc, "@context")).startsWith("https://spdx.org/rdf/"),
    "SBOM Data Format Version": (doc) => everyCreation(doc, "specVersion"),
    "SBOM Generation Context": (doc) =>
      elementsOfType(doc, "software_Sbom").some(
        (sbom) => itemsOf(fieldOf(sbom, "software_sbomType")).length > NONE,
      ),
    "SBOM Timestamp": (doc) => everyCreation(doc, "created"),
    "SBOM Tool Name": (doc) => allFilled(createdWith(doc, "createdUsing"), "name"),
    "SBOM Tool Version": (doc) => {
      const tools = createdWith(doc, "createdUsing");
      return tools.length > NONE && tools.every((tool) => hasVersionedPurl(tool));
    },
    "SBOM Version": (doc) =>
      elementsOfType(doc, "SpdxDocument").some((found) =>
        textAt(found, "spdxId").startsWith("urn:uuid:"),
      ),
  },
};

const FORMATS = { cyclonedx: CYCLONEDX, spdx: SPDX } as const;

const isDocumentElement = (name: ElementName): name is DocumentElement =>
  CISA_ELEMENTS.some((found) => found.name === name && found.scope === "document");

const isComponentElement = (name: ElementName): name is ComponentElement =>
  CISA_ELEMENTS.some((found) => found.name === name && found.scope === "component");

/**
 * The elements a document lacks: the name of each element of the metadata it does not hold, and
 * `<element>: <component>` for each component that lacks one. An SBOM with no component lacks
 * them all.
 */
export const cisaGaps = (doc: object, format: "cyclonedx" | "spdx"): string[] => {
  const checks = FORMATS[format];
  const components = checks.components(doc);
  const names = CISA_ELEMENTS.map((found) => found.name);
  const documentGaps = names
    .filter((name) => isDocumentElement(name))
    .filter((name) => !checks.document[name](doc));
  const componentNames = names.filter((name) => isComponentElement(name));
  if (components.length === NONE) {
    return [...documentGaps, ...componentNames.map((name) => `${name}: no component`)];
  }
  const componentGaps = componentNames.flatMap((name) =>
    components
      .filter(({ value }) => !checks.component[name](value, doc))
      .map(({ ref }) => `${name}: ${ref}`),
  );
  return [...documentGaps, ...componentGaps];
};
