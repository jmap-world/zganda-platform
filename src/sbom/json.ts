// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Reading a parsed JSON document of unknown shape. The checks read SBOMs as plain JSON, as any
 * consumer would, so that they see what the document says and not what the writer meant.
 */

/** Whether a value is a JSON object. */
export const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at a key of an object; the empty string when the value is not an object. */
export const fieldOf = (value: unknown, key: string): unknown => {
  if (isObject(value)) {
    return value[key];
  }
  return "";
};

/** The items of an array; none when the value is not one. */
export const itemsOf = (value: unknown): readonly unknown[] => {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => item);
  }
  return [];
};

/** The text of a string; the empty string for anything else. */
export const textOf = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  return "";
};

/** The text at a key of an object, or the empty string. */
export const textAt = (value: unknown, key: string): string => textOf(fieldOf(value, key));
