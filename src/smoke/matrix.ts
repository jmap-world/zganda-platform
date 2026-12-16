// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Below } from "../below";
import { RefusalError } from "../lib";
import { isTable } from "../toml-table";
import { layersOfVariant } from "../layers";
import { variantById } from "../platform";

/** A layer of a variant, with whether the run builds it or takes it from GHCR. */
export interface SmokeLayer extends Below {
  readonly build: boolean;
}

/** One job of the smoke workflow: a variant, its runner, and every layer it is made of. */
export interface SmokeEntry {
  readonly variant: string;
  readonly runner: string;
  /** The image a Linux job runs in, by digest; absent on the other systems. */
  readonly container?: string;
  readonly layers: readonly SmokeLayer[];
}

type Entry = Readonly<Record<string, unknown>>;

/** The plan's entries, by `<layer>@<key>`, as `bun src/plan.ts` prints them. */
const entriesIn = (plan: unknown): Map<string, Entry> => {
  if (!isTable(plan)) {
    throw new RefusalError("the plan must be the object `bun src/plan.ts` prints");
  }
  const found = new Map<string, Entry>();
  for (const entries of Object.values(plan)) {
    if (!Array.isArray(entries)) {
      throw new RefusalError("each layer of the plan must hold a list of entries");
    }
    for (const entry of entries) {
      if (
        isTable(entry) &&
        typeof entry["layer"] === "string" &&
        typeof entry["key"] === "string"
      ) {
        found.set(`${entry["layer"]}@${entry["key"]}`, entry);
      }
    }
  }
  return found;
};

/** The variant ids the plan builds a layer for. */
const variantsIn = (entries: Readonly<Map<string, Entry>>): string[] => [
  ...new Set(
    [...entries.values()]
      .map((entry) => entry["variant"])
      .filter((variant): variant is string => typeof variant === "string" && variant !== ""),
  ),
];

/** The identity of a plan entry, or an empty string when the plan has no such entry. */
const identityOf = (entries: Readonly<Map<string, Entry>>, name: string): string => {
  const entry = entries.get(name);
  if (!entry || typeof entry["identity"] !== "string") {
    return "";
  }
  return entry["identity"];
};

/** Whether the run builds a layer of the plan: false only when the plan takes it from GHCR. */
const buildOf = (entries: Readonly<Map<string, Entry>>, name: string): boolean => {
  const entry: Entry = entries.get(name) ?? {};
  return entry["build"] !== false;
};

/**
 * The variant's layers with their identities, and whether the run builds each; a layer the plan
 * lacks has an empty identity.
 */
const layersIn = (entries: Readonly<Map<string, Entry>>, id: string): SmokeLayer[] =>
  layersOfVariant(variantById(id)).map(({ key, layer }) => ({
    build: buildOf(entries, `${layer}@${key}`),
    identity: identityOf(entries, `${layer}@${key}`),
    key,
    layer,
  }));

/**
 * The smoke jobs of a build plan: one for each variant whose every layer has an entry, on the
 * runner, and in the image, of the variant's KDE layer. A variant of a blocked platform, or one
 * missing a layer the plan leaves out, has no job.
 */
export const smokeMatrix = (plan: unknown): SmokeEntry[] => {
  const entries = entriesIn(plan);
  return variantsIn(entries).flatMap((variant): SmokeEntry[] => {
    const layers = layersIn(entries, variant);
    const kde = entries.get(`kde@${variant}`);
    if (
      layers.some(({ identity }) => identity === "") ||
      !kde ||
      typeof kde["runner"] !== "string"
    ) {
      return [];
    }
    if (typeof kde["container"] === "string") {
      return [{ container: kde["container"], layers, runner: kde["runner"], variant }];
    }
    return [{ layers, runner: kde["runner"], variant }];
  });
};

/** Each layer as `<layer>@<key>`. */
const named = (list: readonly Readonly<{ layer: string; key: string }>[]): string[] =>
  list.map(({ key, layer }) => `${layer}@${key}`);

/** Refuses a list of layers that is not exactly the variant's, in build order. */
export const checkLayers = (layers: readonly Below[], variant: string): void => {
  const expected = named(layersOfVariant(variantById(variant)));
  const given = named(layers);
  if (given.join(" ") !== expected.join(" ")) {
    throw new RefusalError(
      `the layers given are ${given.join(", ")}, not those of ${variant}: ${expected.join(", ")}`,
    );
  }
};
