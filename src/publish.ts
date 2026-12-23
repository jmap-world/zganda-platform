// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Whether one variant is released. Each variant is decided alone, from its own run and the cold
 * rebuild's holds: a platform or a variant that cannot build keeps its last release, and the
 * stall check names it, while every other variant moves on.
 */

/** A layer as GHCR holds it at the identity the plan computed. */
export interface StoredLayer {
  readonly layer: string;
  readonly key: string;
  readonly identity: string;
  readonly digest: string;
}

/** What one variant's run came to. */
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
  /** The layers the variant's index would list, in build order. */
  readonly layers: readonly StoredLayer[];
}

/**
 * A layer that a cold rebuild did not reproduce at one identity, with the paths that differ and
 * the run that found it. It holds every variant made of that layer at that identity; once the
 * layer's identity changes it holds nothing.
 */
export interface Hold {
  readonly layer: string;
  readonly key: string;
  readonly identity: string;
  readonly paths: readonly string[];
  readonly run: string;
}

/** What is done with a variant, and why. */
export interface VariantDecision {
  readonly state: "publish" | "unchanged" | "held" | "failed";
  readonly reason: string;
}

const NONE = 0;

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

/** Whether two lists of digests are the same, in the same order. */
const sameLayers = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((digest, index) => other[index] === digest);

/** The holds on a variant's own layers, each at the identity the variant is made of. */
export const holdsOn = (
  layers: readonly Omit<StoredLayer, "digest">[],
  holds: readonly Hold[],
): Hold[] =>
  holds.filter((hold) =>
    layers.some(
      (layer) =>
        layer.layer === hold.layer && layer.key === hold.key && layer.identity === hold.identity,
    ),
  );

/** The reason a variant is held: each layer that holds it, and the cold run that found it. */
export const heldText = (holding: readonly Hold[]): string =>
  holding
    .map(
      (hold) =>
        `the cold rebuild ${hold.run} did not reproduce ${hold.layer}@${hold.key} at ${hold.identity}`,
    )
    .join("; ");

/** What a variant is weighed against: what GHCR already holds for it, and the cold holds. */
export interface Standing {
  /** The layer digests of the variant's current index, or none when it was never published. */
  readonly current: readonly string[] | undefined;
  readonly holds: readonly Hold[];
}

/** Whether a passing variant changed: published when it did, or when it has no current index. */
const changeOf = (
  result: Readonly<VariantResult>,
  current: readonly string[] | undefined,
): VariantDecision => {
  const digests = result.layers.map((layer) => layer.digest);
  if (current && sameLayers(digests, current)) {
    return { reason: "its layers are those of its current index", state: "unchanged" };
  }
  if (current) {
    return { reason: "its layers changed", state: "publish" };
  }
  return { reason: "it has no current index", state: "publish" };
};

/**
 * Decides one variant. It is released only when every layer is stored and attested, its smoke
 * test passed and its SBOMs were written, and no cold rebuild holds one of its layers at the
 * identity it is made of. A failure is named before a hold, since it is what needs fixing first;
 * a hold is named even when nothing changed, so that the stall check sees it. A variant whose
 * layers are those its current index lists is unchanged, and gets no new index.
 */
export const decideVariant = (
  variant: string,
  result: Readonly<VariantResult> | undefined,
  standing: Readonly<Standing>,
): VariantDecision => {
  if (!result || result.variant !== variant) {
    return { reason: "it has no result", state: "failed" };
  }
  const failures = failuresOf(result);
  if (failures.length > NONE) {
    return { reason: failures.join(", "), state: "failed" };
  }
  const holding = holdsOn(result.layers, standing.holds);
  if (holding.length > NONE) {
    return { reason: heldText(holding), state: "held" };
  }
  return changeOf(result, standing.current);
};

/**
 * Whether a variant's current release is already made of these layers, with no cold rebuild
 * holding one of them: its run then needs no smoke test, SBOMs or decision again. The release
 * was made only after its smoke test passed, its SBOMs were valid and every layer verified, for
 * exactly these digests, so those steps count as passed; any other outcome of the decision means
 * the variant has to go the whole way.
 */
export const isReleased = (
  variant: string,
  found: Readonly<{ layers: readonly StoredLayer[]; planned: number }>,
  standing: Readonly<Standing>,
): boolean => {
  const result = {
    attested: true,
    built: found.layers.length === found.planned,
    layers: found.layers,
    sbom: true,
    smoke: true,
    variant,
  };
  return decideVariant(variant, result, standing).state === "unchanged";
};
