// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Attachment, type Registry, attach, pushLayer } from "../src/oci";
import { type EnsureRecordDeps, ensureLayerRecord } from "../src/publish/layer-record";
import { afterAll, expect, test } from "bun:test";
import { built, layout, removeRoot } from "./oci-support";
import { expectRefusal } from "./pins-support";

afterAll(removeRoot);

const HEX_DIGITS = 64;
const SUBJECT = `sha256:${"a".repeat(HEX_DIGITS)}`;
const RECORD = `sha256:${"b".repeat(HEX_DIGITS)}`;
const TRIES = 3;
const ONCE = 1;
const FIRST = 0;

/** A registry whose record lookup answers from a list, and the calls made to it. */
const scripted = (
  answers: readonly (readonly string[])[],
): {
  readonly attached: Attachment[];
  readonly looked: string[];
  readonly deps: EnsureRecordDeps;
} => {
  const attached: Attachment[] = [];
  const looked: string[] = [];
  const deps = {
    attach: async (attachment: Attachment): Promise<string> => {
      attached.push(attachment);
      await Promise.resolve();
      return RECORD;
    },
    find: async (_registry: Registry, subject: string): Promise<string[]> => {
      const answer = answers[looked.length] ?? [];
      looked.push(subject);
      await Promise.resolve();
      return [...answer];
    },
    sleep: async (): Promise<void> => {
      await Promise.resolve();
    },
    tries: TRIES,
  };
  return { attached, deps, looked };
};

test("a record the lookup finds is left as it is", async () => {
  const layer = await built("fonts", "all");
  const { attached, deps, looked } = scripted([[RECORD]]);
  expect(await ensureLayerRecord(SUBJECT, layer.record, deps)).toBe(RECORD);
  expect(looked).toEqual([SUBJECT]);
  expect(attached).toEqual([]);
});

test("a record the lookup misses is attached again, as the push attached it", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  const pushedAgain: string[] = [];
  const { attached, deps } = scripted([[], [RECORD]]);
  const found = await ensureLayerRecord(
    digest,
    layer.record,
    Object.assign(deps, {
      attach: async (attachment: Attachment): Promise<string> => {
        attached.push(attachment);
        pushedAgain.push(await attach(attachment, registry));
        return RECORD;
      },
    }),
  );
  expect(found).toBe(RECORD);
  expect(attached).toHaveLength(ONCE);
  expect(attached[FIRST]).toMatchObject({ path: layer.record, subject: digest });
  // The record pushed again is the referrer the push made: the same manifest, byte for byte.
  expect(await ensureLayerRecord(digest, layer.record, { registry })).toBe(
    pushedAgain[FIRST] ?? "",
  );
});

test("a record still missing after the last try fails, after a bounded number of tries", async () => {
  const layer = await built("fonts", "all");
  const { attached, deps, looked } = scripted([]);
  await expectRefusal(ensureLayerRecord(SUBJECT, layer.record, deps), ["has no record attached"]);
  expect(looked).toHaveLength(TRIES);
  expect(attached).toHaveLength(TRIES - ONCE);
});

test("a pushed layer's record is found by the lookup a build uses to pull it", async () => {
  const registry = await layout();
  const layer = await built("fonts", "all");
  const digest = await pushLayer(layer, registry);
  const record = await ensureLayerRecord(digest, layer.record, { registry });
  expect(record).toMatch(/^sha256:[0-9a-f]{64}$/u);
});
