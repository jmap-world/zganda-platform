// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The nightly's publishing steps after its layers are pushed: the decision, which writes the index
 * of every variant it publishes; pushing each index under its dated tag with its SBOMs attached;
 * and, once every index is pushed and attested, moving each variant's tag to it.
 */

import {
  LAYER_ANNOTATION,
  MEDIA,
  VARIANT_ANNOTATION,
  type VariantIndex,
  attach,
  datedTag,
  moveTag,
  pushIndex,
  variantIndex,
} from "../oci";
import { RefusalError, inOrder, sha256File } from "../lib";
import { fieldOf, isObject, itemsOf, textAt, textOf } from "../sbom/json";
import { file, write } from "bun";
import { decide } from "./decide";
import { join } from "node:path/posix";
import { layerNameOf } from "../layer-names";
import { readBlocked } from "../blocked";
import { readReproStatus } from "./status";
import { readdir } from "node:fs/promises";

const NONE = 0;
const CREATED = "org.opencontainers.image.created";
const MILLISECONDS = /\.\d{3}Z$/u;
/** The SBOM files the SBOM job writes for a variant, each with its media type. */
const SBOMS = [
  { mediaType: MEDIA.cyclonedx, name: "sbom.cdx.json" },
  { mediaType: MEDIA.spdx, name: "sbom.spdx.json" },
] as const;

/** Where the decision reads from and writes to, and the run it belongs to. */
export interface DecideRequest {
  readonly plan: string;
  readonly smoke: string;
  readonly sbom: string;
  readonly out: string;
  /** The commit the run built, for each index's `org.opencontainers.image.revision`. */
  readonly revision: string;
  /** The repository's URL, for each index's `org.opencontainers.image.source`. */
  readonly source: string;
}

/** The state a decision gives the nightly's status. */
const stateOf = (
  decided: Readonly<{ publish: readonly string[]; hold: readonly string[] }>,
): string => {
  if (decided.hold.length > NONE) {
    return "held";
  }
  if (decided.publish.length > NONE) {
    return "published";
  }
  return "unchanged";
};

/**
 * Decides the nightly, writes `<variant>.json`, the index of each variant to publish, and
 * `decision.txt`, the reason, into `out`, and returns the step outputs `publish`, the variants as
 * JSON, and `state`.
 */
export const decideNightly = async (request: Readonly<DecideRequest>): Promise<string> => {
  const [plan, blocked, repro] = await Promise.all([
    file(request.plan).json() as Promise<unknown>,
    readBlocked(),
    readReproStatus(),
  ]);
  const decided = await decide({
    annotations: {
      [CREATED]: new Date().toISOString().replace(MILLISECONDS, "Z"),
      "org.opencontainers.image.revision": request.revision,
      "org.opencontainers.image.source": request.source,
    },
    blocked,
    plan,
    reproHold: repro.some((status) => status.state === "hold"),
    sbom: request.sbom,
    smoke: request.smoke,
  });
  await Promise.all(
    [...decided.indexes].map(async ([variant, index]: readonly [string, VariantIndex]) => {
      await write(join(request.out, `${variant}.json`), JSON.stringify(index));
    }),
  );
  await write(join(request.out, "decision.txt"), `${decided.reason}\n`);
  return `publish=${JSON.stringify(decided.publish)}\nstate=${stateOf(decided)}`;
};

/** What the nightly's last job reports: the decision's state and reason, and whether tags moved. */
export interface Outcome {
  /** The decision's state, or empty when the decision was never taken. */
  readonly decided: string;
  /** The result of the job that moves the variants' tags: `success`, `failure`, `skipped`... */
  readonly tagged: string;
  /** The decision's reason, or empty when the decision was never taken. */
  readonly reason: string;
}

/**
 * The state and reason of the nightly's status. A nightly whose decision was never taken, or that
 * decided to publish but did not move every tag, is held: the set it meant to make current is not
 * complete.
 */
export const outcomeOf = (
  outcome: Readonly<Outcome>,
): { state: "published" | "unchanged" | "held"; reason: string } => {
  if (outcome.decided === "unchanged") {
    return { reason: outcome.reason, state: "unchanged" };
  }
  if (outcome.decided === "published" && outcome.tagged === "success") {
    return { reason: outcome.reason, state: "published" };
  }
  if (outcome.decided === "published") {
    return {
      reason: `${outcome.reason} A publish or tag step failed, so not every variant's tag was moved; the run says which step.`,
      state: "held",
    };
  }
  if (outcome.decided === "held") {
    return { reason: outcome.reason, state: "held" };
  }
  return {
    reason: "The nightly failed before it decided what to publish; its run says where.",
    state: "held",
  };
};

/** An object's values as text, for the annotations of an index read back. */
const textsOf = (value: unknown): Record<string, string> => {
  if (!isObject(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, each]: readonly [string, unknown]) => [name, textOf(each)]),
  );
};

/** The index in a file the decision wrote, rebuilt and checked to be byte for byte the same. */
const readIndex = async (path: string): Promise<VariantIndex> => {
  const text = await file(path).text();
  const parsed: unknown = JSON.parse(text);
  const annotations = textsOf(fieldOf(parsed, "annotations"));
  const layers = itemsOf(fieldOf(parsed, "manifests")).map((entry) => ({
    digest: textAt(entry, "digest"),
    layer: layerNameOf(textAt(fieldOf(entry, "annotations"), LAYER_ANNOTATION)),
    size: Number(fieldOf(entry, "size")),
  }));
  const index = variantIndex(annotations[VARIANT_ANNOTATION] ?? "", layers, annotations);
  if (JSON.stringify(index) !== text) {
    throw new RefusalError(`${path} is not an index as the nightly's decision writes one`);
  }
  return index;
};

/**
 * Pushes a variant's index under its dated tag, which never moves, attaches its SBOMs from
 * `sboms`, and returns the step output `digest`. The variant's own tag moves only once every
 * index is pushed and attested.
 */
export const pushVariantIndex = async (
  path: string,
  sboms: string,
  runId: string,
): Promise<string> => {
  const index = await readIndex(path);
  const variant = index.annotations[VARIANT_ANNOTATION] ?? "";
  const created = index.annotations[CREATED] ?? "";
  const digest = await pushIndex(index, datedTag(variant, created, runId));
  await Promise.all(
    SBOMS.map(async ({ mediaType, name }) => {
      await attach({ mediaType, path: join(sboms, name), subject: digest });
    }),
  );
  return `digest=${digest}`;
};

/** Moves each variant's tag to the index the decision wrote for it, the digest of its bytes. */
export const moveVariantTags = async (dir: string): Promise<string> => {
  const listed = await readdir(dir);
  const names = listed.filter((name) => name.endsWith(".json")).toSorted();
  const moved: string[] = [];
  for await (const line of inOrder(names, async (name) => {
    const index = await readIndex(join(dir, name));
    const variant = index.annotations[VARIANT_ANNOTATION] ?? "";
    const digest = `sha256:${await sha256File(join(dir, name))}`;
    await moveTag(digest, variant);
    return `${variant} → ${digest}`;
  })) {
    moved.push(line);
  }
  return moved.join("\n");
};
