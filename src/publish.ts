// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Whether a nightly makes its set current. A set is published only when every variant of every
 * platform that is not blocked succeeded: a partial set would leave zganda's variants built from
 * different pins. A blocked platform is left out, keeps what it last published, and is named.
 */

import type { BlockedPlatform } from "./blocked";
import { VARIANTS } from "./platform";

/** What one variant came to in a nightly. */
export interface VariantResult {
  readonly variant: string;
  /** Every layer of the variant is in GHCR at the identity the plan computed. */
  readonly built: boolean;
  /** The smoke program built against the variant and every check passed. */
  readonly smoke: boolean;
  /** Both SBOMs were written and passed their validators. */
  readonly sbom: boolean;
  /** Every layer the variant's index lists has a build provenance attestation that verifies. */
  readonly attested: boolean;
  /** The digests of the layers the variant's index would list, in build order. */
  readonly layers: readonly string[];
}

/** Which variants to publish, which are held, which have not changed, and why. */
export interface Decision {
  readonly publish: string[];
  readonly hold: string[];
  readonly unchanged: string[];
  readonly reason: string;
}

const NONE = 0;
const REPRO_HOLD =
  "the weekly cold rebuild did not reproduce the published layers and holds the nightly";

/** What a variant failed at, as phrases; none when it passed every step. */
const failuresOf = (result: Readonly<VariantResult>): string[] => {
  const steps = [
    [result.built, "a layer did not build or was not pushed"],
    [result.smoke, "the smoke test did not pass"],
    [result.sbom, "the SBOM was not written"],
    [result.attested, "a layer's attestation does not verify"],
  ] as const;
  return steps.filter(([ok]) => !ok).map(([, why]) => why);
};

/** Why a variant cannot be published, as a list of one `<variant>: <why>`, or none. */
const problemOf = (variant: string, results: readonly Readonly<VariantResult>[]): string[] => {
  const result = results.find((each) => each.variant === variant);
  if (!result) {
    return [`${variant}: it has no result`];
  }
  const failures = failuresOf(result);
  if (failures.length === NONE) {
    return [];
  }
  return [`${variant}: ${failures.join(", ")}`];
};

/** Whether two lists of digests are the same, in the same order. */
const sameLayers = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((digest, index) => other[index] === digest);

/** The sentences that name each blocked platform, its component and why, for every reason. */
const blockedText = (blocked: readonly Readonly<BlockedPlatform>[]): string =>
  blocked
    .map(
      (entry) =>
        ` ${entry.platform} is blocked by ${entry.component} since ${entry.since} (${entry.reason}), and keeps what it last published.`,
    )
    .join("");

/** What a nightly's decision is taken from. */
export interface PublishInputs {
  readonly results: readonly Readonly<VariantResult>[];
  /** The platforms blocked.toml lists. */
  readonly blocked: readonly Readonly<BlockedPlatform>[];
  /** Whether the weekly cold rebuild's last verdict holds the nightly. */
  readonly reproHold: boolean;
  /**
   * Each variant → the layer digests of its current index. A variant that has never been
   * published is absent.
   */
  readonly current: Readonly<Map<string, readonly string[]>>;
}

/** Every reason the set cannot be published: the cold rebuild's hold, then each variant's. */
const problemsOf = (inputs: Readonly<PublishInputs>, considered: readonly string[]): string[] => {
  const problems = considered.flatMap((variant) => problemOf(variant, inputs.results));
  if (inputs.reproHold) {
    return [REPRO_HOLD, ...problems];
  }
  return problems;
};

/** The sentence naming the variants left as they were, or nothing when every one changed. */
const unchangedText = (unchanged: readonly string[]): string => {
  if (unchanged.length === NONE) {
    return "";
  }
  return ` Unchanged: ${unchanged.join(", ")}.`;
};

/** The decision when every considered variant passed: publish those whose layers changed. */
const changedOf = (inputs: Readonly<PublishInputs>, considered: readonly string[]): Decision => {
  const unchanged = considered.filter((variant) => {
    const found = inputs.results.find((each) => each.variant === variant);
    const current = inputs.current.get(variant);
    return Boolean(found && current && sameLayers(found.layers, current));
  });
  const publish = considered.filter((variant) => !unchanged.includes(variant));
  const blocked = blockedText(inputs.blocked);
  if (publish.length === NONE) {
    return {
      hold: [],
      publish,
      reason: `Published nothing: nothing changed, every variant's layers are those of its current index.${blocked}`,
      unchanged,
    };
  }
  return {
    hold: [],
    publish,
    reason: `Published ${publish.join(", ")}.${unchangedText(unchanged)}${blocked}`,
    unchanged,
  };
};

/**
 * Decides what a nightly publishes. Every variant of a platform that is not blocked must have
 * built, passed its smoke test, had its SBOM written and every layer attested; while the weekly
 * cold rebuild holds, or when any variant falls short, every variant is held. A variant whose
 * layers are those its current index lists is unchanged: no index is pushed for it, so a night
 * that changed nothing publishes no new digest.
 */
export const decidePublish = (inputs: Readonly<PublishInputs>): Decision => {
  const stopped = new Set<string>(inputs.blocked.map((entry) => entry.platform));
  const considered = VARIANTS.filter((variant) => !stopped.has(variant.platform)).map(
    (variant) => variant.id,
  );
  const problems = problemsOf(inputs, considered);
  if (problems.length > NONE) {
    return {
      hold: considered,
      publish: [],
      reason: `Held, nothing is published: ${problems.join("; ")}.${blockedText(inputs.blocked)}`,
      unchanged: [],
    };
  }
  return changedOf(inputs, considered);
};
