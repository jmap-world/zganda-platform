// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** Reading an SPDX 3.0.1 JSON-LD document: its elements, and what it says of each component. */

import { type ComponentFacts, NO_ASSERTION } from "./common";
import { fieldOf, itemsOf, textAt, textOf } from "./json";

export const SPDX_CONTEXT = "https://spdx.org/rdf/3.0.1/spdx-context.jsonld";
/** SPDX's name of the one hash algorithm the pins use. */
export const SPDX_SHA256 = "sha256";
/** The individual that stands for a licence no one asserts. */
export const SPDX_NO_ASSERTION = "expandedlicensing_NoAssertionLicense";
const COMPONENT_PATH = "/component/";
const ABSENT = -1;

/** The IRI of a component's package, below a document's base: the ref, encoded. */
export const componentIdOf = (base: string, ref: string): string =>
  `${base}${COMPONENT_PATH}${encodeURIComponent(ref)}`;

/** The ref a component's IRI was made from, or the empty string for any other element. */
export const spdxRefOf = (spdxId: string): string => {
  const at = spdxId.indexOf(COMPONENT_PATH);
  if (at === ABSENT) {
    return "";
  }
  return decodeURIComponent(spdxId.slice(at + COMPONENT_PATH.length));
};

/** The elements of a document's graph. */
const graphOf = (doc: object): readonly unknown[] => itemsOf(fieldOf(doc, "@graph"));

/** The elements of a type. */
export const elementsOfType = (doc: object, type: string): unknown[] =>
  graphOf(doc).filter((found) => textAt(found, "type") === type);

/** The element with an IRI. */
export const elementWithId = (doc: object, spdxId: string): unknown =>
  graphOf(doc).find((found) => textAt(found, "spdxId") === spdxId);

/** The IRIs a list of an element holds. */
export const idsAt = (value: unknown, key: string): string[] =>
  itemsOf(fieldOf(value, key)).map((found) => textOf(found));

/** The packages of the components: every package but the ones an SBOM's root names. */
export const componentPackages = (doc: object): unknown[] => {
  const roots = new Set(
    elementsOfType(doc, "software_Sbom").flatMap((sbom) => idsAt(sbom, "rootElement")),
  );
  return elementsOfType(doc, "software_Package").filter(
    (found) => !roots.has(textAt(found, "spdxId")),
  );
};

/** The licence a package declares, as its expression, `NOASSERTION`, or the empty string. */
export const spdxLicenseOf = (doc: object, spdxId: string): string => {
  const declared = elementsOfType(doc, "Relationship").find(
    (found) =>
      textAt(found, "relationshipType") === "hasDeclaredLicense" &&
      textAt(found, "from") === spdxId,
  );
  const [to = ""] = idsAt(declared, "to");
  if (to === SPDX_NO_ASSERTION) {
    return NO_ASSERTION;
  }
  return textAt(elementWithId(doc, to), "simplelicensing_licenseExpression");
};

/** The SHA-256 a package is verified with, or the empty string. */
const sha256Of = (found: unknown): string => {
  const methods = itemsOf(fieldOf(found, "verifiedUsing"));
  return textAt(
    methods.find((method) => textAt(method, "algorithm") === SPDX_SHA256),
    "hashValue",
  );
};

/** What an SPDX document says of each component's package. */
export const spdxFacts = (doc: object): ComponentFacts[] =>
  componentPackages(doc).map((found) => {
    const spdxId = textAt(found, "spdxId");
    return {
      license: spdxLicenseOf(doc, spdxId),
      name: textAt(found, "name"),
      purl: textAt(found, "software_packageUrl"),
      ref: spdxRefOf(spdxId),
      sha256: sha256Of(found),
      version: textAt(found, "software_packageVersion"),
    };
  });
