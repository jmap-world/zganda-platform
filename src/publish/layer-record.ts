// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Making sure a published layer's record can be found. GHCR has no referrers API, so each tool
 * that attaches a referrer rewrites one index under the tag `sha256-<digest>`, read and written
 * again; when the attestation is pushed seconds after the record, the index it writes can leave
 * the record out. The record's manifest stays in the registry, but a build looking for it finds
 * none, and every build that needs the layer would fail. A publish therefore looks the record up
 * as a build does, and attaches it again while it is missing: the same file with the same
 * creation time is the same manifest, so attaching it again only puts it back in the index.
 */

import { type Attachment, GHCR, type Registry, attach, recordAttachment } from "../oci";
import { RefusalError } from "../lib";
import { sleep as bunSleep } from "bun";
import { checkDigest } from "../oci-names";
import { layerRecords } from "./pull";
import process from "node:process";

/** How the record is looked for and attached again, and how often. */
export interface EnsureRecordDeps {
  readonly registry?: Registry;
  readonly find?: (registry: Registry, subject: string) => Promise<string[]>;
  readonly attach?: (attachment: Attachment, registry: Registry) => Promise<string>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** How many times the record is looked for; it is attached again after each miss but the last. */
  readonly tries?: number;
}

const TRIES = 4;
/** GHCR shows a tag's new manifest to every reader within seconds. */
const FIRST_WAIT_MS = 10_000;
const DOUBLE = 2;
const ONE = 1;
const FIRST = 0;

/**
 * Returns the digest of the record attached to a layer's manifest, attaching the record at
 * `record` again whenever the lookup builds use finds none, and refuses when the last lookup
 * still finds none.
 */
export const ensureLayerRecord = async (
  subject: string,
  record: string,
  deps: Readonly<EnsureRecordDeps> = {},
): Promise<string> => {
  const {
    attach: attachAgain = attach,
    find = layerRecords,
    registry = GHCR,
    sleep = bunSleep,
    tries = TRIES,
  } = deps;
  checkDigest(subject);
  const attachment = await recordAttachment(record, subject);
  const from = async (tried: number, waitMs: number): Promise<string> => {
    const listed = await find(registry, subject);
    const found = listed.at(FIRST) ?? "";
    if (found !== "") {
      return found;
    }
    if (tried >= tries) {
      throw new RefusalError(
        `${registry.name}@${subject} has no record attached after ${String(tried)} lookups, though it was attached again after each miss`,
      );
    }
    process.stderr.write(
      `${registry.name}@${subject} has no record attached; attaching it again\n`,
    );
    await attachAgain(attachment, registry);
    await sleep(waitMs);
    return from(tried + ONE, waitMs * DOUBLE);
  };
  const digest = await from(ONE, FIRST_WAIT_MS);
  return digest;
};
