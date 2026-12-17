// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The two status records in GHCR, each one JSON file under its own tag and media type: the
 * weekly cold rebuild's verdict, which the nightly reads, and the last nightly's outcome, which
 * the stall check reads. A newer record moves the tag; the older ones stay, as every artefact
 * does.
 */

import { GHCR, MEDIA, type Registry } from "../oci";
import { fieldOf, itemsOf, textAt, textOf } from "../sbom/json";
import { file, write } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { readingGhcr, tagsOf } from "./ghcr";
import { RefusalError } from "../lib";
import { join } from "node:path/posix";
import { runRetrying } from "../retry";
import { tmpdir } from "node:os";

/** The layers whose rebuild differed from what was published, with the paths that differ. */
export interface Differing {
  readonly layer: string;
  readonly key: string;
  readonly paths: readonly string[];
}

/** The weekly cold rebuild's verdict. While it is `hold`, no nightly publishes. */
export interface ReproStatus {
  readonly state: "clear" | "hold";
  /** The URL of the workflow run that wrote it. */
  readonly run: string;
  readonly differing: readonly Differing[];
}

/** What the last nightly came to. */
export interface NightlyStatus {
  readonly state: "published" | "unchanged" | "held";
  /** The URL of the workflow run that wrote it. */
  readonly run: string;
  /** When it was written, as RFC 3339. */
  readonly at: string;
  readonly reason: string;
}

interface Kind {
  readonly tag: string;
  readonly mediaType: string;
}

const REPRO: Kind = { mediaType: MEDIA.reproStatus, tag: "repro-status" };
const NIGHTLY: Kind = { mediaType: MEDIA.nightlyStatus, tag: "nightly-status" };
const REPRO_STATES = ["clear", "hold"] as const;
const NIGHTLY_STATES = ["published", "unchanged", "held"] as const;

/** One of the allowed states, or a refusal naming where the record came from. */
const stateOf = <State extends string>(
  value: unknown,
  states: readonly State[],
  where: string,
): State => {
  const state = textAt(value, "state");
  const found = states.find((each) => each === state);
  if (typeof found !== "string") {
    throw new RefusalError(`${where}: the state \`${state}\` is none of ${states.join(", ")}`);
  }
  return found;
};

/** The cold rebuild's verdict, checked. */
export const reproStatusFrom = (value: unknown, where: string): ReproStatus => ({
  differing: itemsOf(fieldOf(value, "differing")).map((entry) => ({
    key: textAt(entry, "key"),
    layer: textAt(entry, "layer"),
    paths: itemsOf(fieldOf(entry, "paths")).map((path) => textOf(path)),
  })),
  run: textAt(value, "run"),
  state: stateOf(value, REPRO_STATES, where),
});

/** A nightly's outcome, checked; its time must be one `Date` reads. */
export const nightlyStatusFrom = (value: unknown, where: string): NightlyStatus => {
  const at = textAt(value, "at");
  if (Number.isNaN(Date.parse(at))) {
    throw new RefusalError(`${where}: \`at\` is \`${at}\`, not a date and time`);
  }
  return {
    at,
    reason: textAt(value, "reason"),
    run: textAt(value, "run"),
    state: stateOf(value, NIGHTLY_STATES, where),
  };
};

/** Runs `step` with a fresh temporary directory, removed afterwards. */
const inTemporary = async <Result>(step: (dir: string) => Promise<Result>): Promise<Result> => {
  const dir = await mkdtemp(join(tmpdir(), "zganda-status-"));
  try {
    const result = await step(dir);
    return result;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/** Pushes a record as the one file of an artefact of its media type, under its tag. */
const pushRecord = async (kind: Kind, value: unknown, registry: Registry): Promise<void> => {
  await inTemporary(async (dir) => {
    const name = `${kind.tag}.json`;
    await write(join(dir, name), JSON.stringify(value));
    await runRetrying(
      "oras push",
      [
        "oras",
        "push",
        ...registry.flags,
        "--artifact-type",
        kind.mediaType,
        `${registry.name}:${kind.tag}`,
        `${name}:${kind.mediaType}`,
      ],
      { retry: registry.retry, run: { cwd: dir } },
    );
  });
};

/** The record under a tag, as a list of one, or none when the tag does not exist yet. */
const readRecord = async (kind: Kind, registry: Registry): Promise<unknown[]> => {
  const tags = await tagsOf(registry);
  if (!tags.has(kind.tag)) {
    return [];
  }
  const text = await readingGhcr(`reading ${registry.name}:${kind.tag}`, async () => {
    const read = await inTemporary(async (dir) => {
      await runRetrying(
        "oras pull",
        ["oras", "pull", ...registry.flags, "-o", dir, `${registry.name}:${kind.tag}`],
        { retry: registry.retry },
      );
      const found = await file(join(dir, `${kind.tag}.json`)).text();
      return found;
    });
    return read;
  });
  const parsed: unknown = JSON.parse(text);
  return [parsed];
};

export const pushReproStatus = async (
  status: Readonly<ReproStatus>,
  registry: Registry = GHCR,
): Promise<void> => {
  await pushRecord(REPRO, reproStatusFrom(status, "the cold rebuild's verdict"), registry);
};

export const pushNightlyStatus = async (
  status: Readonly<NightlyStatus>,
  registry: Registry = GHCR,
): Promise<void> => {
  await pushRecord(NIGHTLY, nightlyStatusFrom(status, "the nightly's outcome"), registry);
};

/** The cold rebuild's last verdict, or none before the first cold rebuild has written one. */
export const readReproStatus = async (registry: Registry = GHCR): Promise<ReproStatus[]> => {
  const found = await readRecord(REPRO, registry);
  return found.map((value) => reproStatusFrom(value, `${registry.name}:${REPRO.tag}`));
};

/** The last nightly's outcome, or none before the first nightly has written one. */
export const readNightlyStatus = async (registry: Registry = GHCR): Promise<NightlyStatus[]> => {
  const found = await readRecord(NIGHTLY, registry);
  return found.map((value) => nightlyStatusFrom(value, `${registry.name}:${NIGHTLY.tag}`));
};
