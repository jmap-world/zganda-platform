// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The status records in GHCR: what each variant's last run came to (`variant-status-<variant>`),
 * when each platform's run last reported (`platform-status-<platform>`), and the layers the cold
 * rebuilds hold (`repro-status`). The release reads the holds, and the stall check reads all
 * three.
 */

import { GHCR, MEDIA, type Registry } from "../oci";
import type { Hold, VariantDecision } from "../publish";
import { PLATFORMS, type PlatformId, VARIANTS, variantById } from "../platform";
import { type RecordKind, pushRecord, readRecord } from "./record";
import { RefusalError, mapInBatches } from "../lib";
import { fieldOf, itemsOf, textAt, textOf } from "../sbom/json";
import { tagsOf } from "./ghcr";

/** What a variant's last run came to. */
export interface VariantStatus {
  readonly variant: string;
  readonly state: "published" | "unchanged" | "held" | "failed";
  readonly reason: string;
  /** The URL of the workflow run that wrote it. */
  readonly run: string;
  /** When it was written, as RFC 3339. */
  readonly at: string;
  /**
   * When the variant last published or was found unchanged, as RFC 3339; carried over from the
   * earlier record otherwise, and absent while it has never passed.
   */
  readonly passed?: string;
}

/** That a platform's run reached its end and reported, whatever its variants came to. */
export interface PlatformStatus {
  readonly platform: PlatformId;
  readonly run: string;
  readonly at: string;
}

/** The layers the cold rebuilds did not reproduce, as the last cold run left them. */
export interface ReproStatus {
  readonly run: string;
  readonly at: string;
  readonly holds: readonly Hold[];
}

/** The state and reason a variant's record is written with. */
export interface Outcome {
  readonly state: VariantStatus["state"];
  readonly reason: string;
}

const REPRO: RecordKind = { mediaType: MEDIA.reproStatus, tag: "repro-status" };
const STATES = ["published", "unchanged", "held", "failed"] as const;
/** How many records are read at once: each is a request to GHCR. */
const AT_ONCE = 4;

const variantKind = (variant: string): RecordKind => ({
  mediaType: MEDIA.variantStatus,
  tag: `variant-status-${variant}`,
});

const platformKind = (platform: string): RecordKind => ({
  mediaType: MEDIA.platformStatus,
  tag: `platform-status-${platform}`,
});

/** A time a `Date` reads, or a refusal naming the field and where the record came from. */
const timeAt = (value: unknown, name: string, where: string): string => {
  const at = textAt(value, name);
  if (Number.isNaN(Date.parse(at))) {
    throw new RefusalError(`${where}: \`${name}\` is \`${at}\`, not a date and time`);
  }
  return at;
};

/** A variant's record, checked. */
export const variantStatusFrom = (value: unknown, where: string): VariantStatus => {
  const state = textAt(value, "state");
  const found = STATES.find((each) => each === state);
  if (typeof found !== "string") {
    throw new RefusalError(`${where}: the state \`${state}\` is none of ${STATES.join(", ")}`);
  }
  const status = {
    at: timeAt(value, "at", where),
    reason: textAt(value, "reason"),
    run: textAt(value, "run"),
    state: found,
    variant: variantById(textAt(value, "variant")).id,
  };
  if (typeof fieldOf(value, "passed") !== "string") {
    return status;
  }
  return Object.assign(status, { passed: timeAt(value, "passed", where) });
};

/** A platform's report, checked. */
export const platformStatusFrom = (value: unknown, where: string): PlatformStatus => {
  const platform = textAt(value, "platform");
  const found = Object.values(PLATFORMS).find((each) => each.id === platform);
  if (!found) {
    throw new RefusalError(`${where}: \`${platform}\` is not a platform`);
  }
  return { at: timeAt(value, "at", where), platform: found.id, run: textAt(value, "run") };
};

/** The cold rebuilds' holds, checked. */
export const reproStatusFrom = (value: unknown, where: string): ReproStatus => ({
  at: timeAt(value, "at", where),
  holds: itemsOf(fieldOf(value, "holds")).map((entry) => ({
    identity: textAt(entry, "identity"),
    key: textAt(entry, "key"),
    layer: textAt(entry, "layer"),
    paths: itemsOf(fieldOf(entry, "paths")).map((path) => textOf(path)),
    run: textAt(entry, "run"),
  })),
  run: textAt(value, "run"),
});

/**
 * The record a variant's run writes: `passed` is now when it published or was unchanged, and is
 * otherwise taken from the earlier record, so that the stall check counts from the last pass.
 */
export const variantRecord = (
  previous: readonly Readonly<VariantStatus>[],
  next: Readonly<Omit<VariantStatus, "passed">>,
): VariantStatus => {
  const record: VariantStatus = {
    at: next.at,
    reason: next.reason,
    run: next.run,
    state: next.state,
    variant: next.variant,
  };
  if (next.state === "published" || next.state === "unchanged") {
    return Object.assign(record, { passed: next.at });
  }
  const earlier = previous.find(
    (each) => each.variant === next.variant && typeof each.passed === "string",
  );
  if (!earlier) {
    return record;
  }
  return Object.assign(record, { passed: earlier.passed });
};

/**
 * What a variant's run came to, from its decision and the result of its release job. A variant
 * decided for release is published only once the release succeeded, which moves its tag last;
 * one whose run stopped before it was decided failed.
 */
export const outcomeOf = (
  decision: Readonly<VariantDecision> | undefined,
  released: string,
): Outcome => {
  if (!decision) {
    return { reason: "the run stopped before the variant was decided", state: "failed" };
  }
  if (decision.state !== "publish") {
    return { reason: decision.reason, state: decision.state };
  }
  if (released === "success") {
    return { reason: decision.reason, state: "published" };
  }
  return {
    reason: `${decision.reason}, but its release did not finish (${released})`,
    state: "failed",
  };
};

export const pushVariantStatus = async (
  status: Readonly<VariantStatus>,
  registry: Registry = GHCR,
): Promise<void> => {
  const checked = variantStatusFrom(status, "the variant's record");
  await pushRecord(variantKind(checked.variant), checked, registry);
};

/** One variant's last record, or none before its first run on `main`. */
export const readVariantStatus = async (
  variant: string,
  registry: Registry = GHCR,
): Promise<VariantStatus[]> => {
  const kind = variantKind(variantById(variant).id);
  const found = await readRecord(kind, await tagsOf(registry), registry);
  return found.map((value) => variantStatusFrom(value, `${registry.name}:${kind.tag}`));
};

/** The last record of every variant that has one. */
export const readVariantStatuses = async (registry: Registry = GHCR): Promise<VariantStatus[]> => {
  const tags = await tagsOf(registry);
  const found = await mapInBatches([...VARIANTS], AT_ONCE, async (variant) => {
    const kind = variantKind(variant.id);
    const read = await readRecord(kind, tags, registry);
    return read.map((value) => variantStatusFrom(value, `${registry.name}:${kind.tag}`));
  });
  return found.flat();
};

export const pushPlatformStatus = async (
  status: Readonly<PlatformStatus>,
  registry: Registry = GHCR,
): Promise<void> => {
  const checked = platformStatusFrom(status, "the platform's report");
  await pushRecord(platformKind(checked.platform), checked, registry);
};

/** The last report of every platform that has one. */
export const readPlatformStatuses = async (
  registry: Registry = GHCR,
): Promise<PlatformStatus[]> => {
  const tags = await tagsOf(registry);
  const found = await mapInBatches(Object.keys(PLATFORMS), AT_ONCE, async (platform) => {
    const kind = platformKind(platform);
    const read = await readRecord(kind, tags, registry);
    return read.map((value) => platformStatusFrom(value, `${registry.name}:${kind.tag}`));
  });
  return found.flat();
};

export const pushReproStatus = async (
  status: Readonly<ReproStatus>,
  registry: Registry = GHCR,
): Promise<void> => {
  await pushRecord(REPRO, reproStatusFrom(status, "the cold rebuild's holds"), registry);
};

/** The cold rebuilds' holds, or none before the first cold run on `main` has written them. */
export const readReproStatus = async (registry: Registry = GHCR): Promise<ReproStatus[]> => {
  const found = await readRecord(REPRO, await tagsOf(registry), registry);
  return found.map((value) => reproStatusFrom(value, `${registry.name}:${REPRO.tag}`));
};
