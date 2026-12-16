// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { fieldOf, isObject, itemsOf, textAt } from "../src/sbom/json";

/**
 * One step into a JSON document: a key of an object, or the first item of an array whose fields
 * have the values given.
 */
export type Step = string | Readonly<Record<string, string>>;

/** Whether an item has every field of a matcher. */
const matches = (item: unknown, matcher: Readonly<Record<string, string>>): boolean =>
  Object.keys(matcher).every((key) => textAt(item, key) === matcher[key]);

/** The value one step reaches, or the empty string where it reaches nothing. */
const stepInto = (value: unknown, step: Step): unknown => {
  if (typeof step === "string") {
    return fieldOf(value, step);
  }
  return itemsOf(value).find((item) => matches(item, step)) ?? "";
};

/** The object a path ends in, in a copy of a document, and the key it ends with. */
const endOf = (copy: unknown, path: readonly Step[]): { parent: object; key: string } => {
  const steps = [...path];
  const key = steps.pop();
  let parent = copy;
  for (const step of steps) {
    parent = stepInto(parent, step);
  }
  if (!isObject(parent) || typeof key !== "string") {
    throw new TypeError(`${JSON.stringify(path)} does not end at a key of an object`);
  }
  return { key, parent };
};

/** A copy of a document, with the value at the end of a path taken out. */
export const without = (doc: object, path: readonly Step[]): object => {
  const copy = globalThis.structuredClone(doc);
  const { key, parent } = endOf(copy, path);
  Reflect.deleteProperty(parent, key);
  return copy;
};

/** A copy of a document, with the value at the end of a path set. */
export const withValue = (doc: object, path: readonly Step[], value: unknown): object => {
  const copy = globalThis.structuredClone(doc);
  const { key, parent } = endOf(copy, path);
  Reflect.set(parent, key, value);
  return copy;
};

/** Every value reached by following the keys, through arrays. */
export const nodesOf = (doc: unknown, path: readonly string[]): unknown[] => {
  let found: readonly unknown[] = [doc];
  for (const key of path) {
    found = found.flatMap((value) => {
      const next = fieldOf(value, key);
      if (Array.isArray(next)) {
        return itemsOf(next);
      }
      return [next];
    });
  }
  return [...found];
};

/** The properties of a CycloneDX object, as name and value. */
export const propertiesOf = (value: unknown): { name: string; value: string }[] =>
  itemsOf(fieldOf(value, "properties")).map((property) => ({
    name: textAt(property, "name"),
    value: textAt(property, "value"),
  }));

/** The CycloneDX component with a bom-ref. */
export const componentWithRef = (doc: object, ref: string): unknown =>
  itemsOf(fieldOf(doc, "components")).find((found) => textAt(found, "bom-ref") === ref);
