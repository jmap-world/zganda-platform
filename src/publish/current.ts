// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Whether a variant's run needs its smoke test, SBOMs and decision at all: a variant whose
 * current release is already made of the layers planned has nothing new to test or release.
 */

import { DECISION_FILE, currentIndex, storedLayer } from "./variant";
import { GHCR, type Registry } from "../oci";
import type { Below } from "../below";
import { isReleased } from "../publish";
import { join } from "node:path/posix";
import { mapInBatches } from "../lib";
import { readReproStatus } from "./status";
import { tagsOf } from "./ghcr";
import { write } from "bun";

/** How many layers are read at once: each is a request to GHCR. */
const AT_ONCE = 4;

/** The variant, its layers as the plan's `smoke` lists them, and where a decision goes. */
export interface CurrentRequest {
  readonly variant: string;
  readonly layers: readonly Below[];
  readonly out: string;
  readonly registry?: Registry;
}

/**
 * Whether the variant's current release is already made of the planned layers, as the step
 * output `current=true|false`. When it is, `decision.json` records the variant as unchanged, so
 * that its status is pushed without a smoke test. A layer's attestation is not verified again:
 * only a digest equal to one the current index lists counts, and those verified when it was
 * released.
 */
export const currentRun = async (request: Readonly<CurrentRequest>): Promise<string> => {
  const registry = request.registry ?? GHCR;
  const reading = { registry, tags: await tagsOf(registry) };
  const [found, published, repro] = await Promise.all([
    mapInBatches([...request.layers], AT_ONCE, async (layer) => {
      const each = await storedLayer(layer, reading);
      return each;
    }),
    currentIndex(request.variant, reading),
    readReproStatus(registry),
  ]);
  const [current] = published;
  const released = isReleased(
    request.variant,
    { layers: found.flat(), planned: request.layers.length },
    { current, holds: repro.flatMap((each) => each.holds) },
  );
  if (released) {
    await write(
      join(request.out, DECISION_FILE),
      JSON.stringify({
        reason: "its current release holds these layers, and nothing was built",
        state: "unchanged",
        variant: request.variant,
      }),
    );
  }
  return `current=${String(released)}`;
};
