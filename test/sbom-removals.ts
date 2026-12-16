// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * For each of CISA's elements an SBOM holds, the paths whose removal takes it out of a document:
 * from the metadata, or from the component the paths name.
 */

import type { Step } from "./sbom-support";

type Removals = Readonly<Record<string, readonly (readonly Step[])[]>>;

/** The paths of a CycloneDX document, for the component with a bom-ref. */
export const cycloneDxRemovals = (ref: string): Removals => {
  const component = ["components", { "bom-ref": ref }];
  const hash = [...component, "hashes", { alg: "SHA-256" }];
  const tool = ["metadata", "tools", "components", { type: "application" }];
  return {
    "Component Dependency Relationship": [["dependencies"]],
    "Component Hash Algorithm": [[...hash, "alg"]],
    "Component Hash Value": [[...hash, "content"]],
    "Component Identifiers": [
      [...component, "purl"],
      [...component, "cpe"],
    ],
    "Component License": [[...component, "licenses"]],
    "Component Name": [[...component, "name"]],
    "Component Producer": [[...component, "manufacturer"]],
    "Component Version": [[...component, "version"]],
    "SBOM Author": [["metadata", "authors"]],
    "SBOM Data Format Name": [["bomFormat"]],
    "SBOM Data Format Version": [["specVersion"]],
    "SBOM Generation Context": [["metadata", "lifecycles"]],
    "SBOM Timestamp": [["metadata", "timestamp"]],
    "SBOM Tool Name": [[...tool, "name"]],
    "SBOM Tool Version": [[...tool, "version"]],
    "SBOM Version": [["serialNumber"]],
  };
};

const ofType = (type: string): Step[] => ["@graph", { type }];

/** The paths of an SPDX document, for the component's package with an IRI. */
export const spdxRemovals = (spdxId: string): Removals => {
  const component = ["@graph", { spdxId }];
  const hash = [...component, "verifiedUsing", { type: "Hash" }];
  const creation = ofType("CreationInfo");
  const declared = { from: spdxId, relationshipType: "hasDeclaredLicense" };
  return {
    "Component Dependency Relationship": [["@graph", { relationshipType: "contains" }, "to"]],
    "Component Hash Algorithm": [[...hash, "algorithm"]],
    "Component Hash Value": [[...hash, "hashValue"]],
    "Component Identifiers": [
      [...component, "software_packageUrl"],
      [...component, "externalIdentifier"],
    ],
    "Component License": [["@graph", declared, "to"]],
    "Component Name": [[...component, "name"]],
    "Component Producer": [[...component, "originatedBy"]],
    "Component Version": [[...component, "software_packageVersion"]],
    "SBOM Author": [[...creation, "createdBy"]],
    "SBOM Data Format Name": [["@context"]],
    "SBOM Data Format Version": [[...creation, "specVersion"]],
    "SBOM Generation Context": [[...ofType("software_Sbom"), "software_sbomType"]],
    "SBOM Timestamp": [[...creation, "created"]],
    "SBOM Tool Name": [[...ofType("Tool"), "name"]],
    "SBOM Tool Version": [[...ofType("Tool"), "externalIdentifier"]],
    "SBOM Version": [[...ofType("SpdxDocument"), "spdxId"]],
  };
};
