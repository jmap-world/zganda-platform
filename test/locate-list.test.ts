// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type ArtifactRef, listArtifacts } from "../src/locate";
import { expect, test } from "bun:test";
import { artifactName } from "../src/below";
import { sumOf } from "./pins-support";

const BRANCH = "work/task";
const BASE = { identity: sumOf("b"), key: "windows-x64-debug", layer: "base" } as const;

/** Two artifacts as GitHub's list of a repository's artifacts gives them. */
const FIRST_LISTED = {
  created_at: "2026-12-17T03:04:17Z",
  expired: false,
  id: 17_073_874_754,
  name: artifactName(BASE),
  workflow_run: {
    head_branch: BRANCH,
    head_repository_id: 1_489_321_383,
    id: 49_892_103_194,
    repository_id: 1_489_321_383,
  },
};
const LISTED = [
  FIRST_LISTED,
  {
    created_at: "2026-12-16T03:04:17Z",
    expired: true,
    id: 17_073_874_755,
    name: artifactName(BASE),
    workflow_run: {
      head_branch: BRANCH,
      head_repository_id: 99,
      id: 49_892_103_195,
      repository_id: 1_489_321_383,
    },
  },
];

/** One page holding the artifacts, as `gh api --paginate --slurp` prints it. */
const pagesOf = (artifacts: readonly unknown[]): string =>
  JSON.stringify([{ artifacts, total_count: artifacts.length }]);

/** A `run` for `listArtifacts` that prints the text given, and the commands it was given. */
const answering = (
  text: string,
): Readonly<{ asked: string[][]; run: (cmd: readonly string[]) => Promise<string> }> => {
  const asked: string[][] = [];
  const run = async (cmd: readonly string[]): Promise<string> => {
    asked.push([...cmd]);
    await Promise.resolve();
    return text;
  };
  return { asked, run };
};

test("the artifacts are read from GitHub's API, with the run's head branch and repository", async () => {
  const { asked, run } = answering(pagesOf(LISTED));
  const listed = await listArtifacts([artifactName(BASE)], { run });
  expect(asked.flat()).toContain(
    `repos/jmap-world/zganda-platform/actions/artifacts?name=${artifactName(BASE)}&per_page=100`,
  );
  expect(listed).toEqual([
    {
      branch: BRANCH,
      createdAt: "2026-12-17T03:04:17Z",
      expired: false,
      name: artifactName(BASE),
      run: 49_892_103_194,
      sameRepository: true,
    },
    {
      branch: BRANCH,
      createdAt: "2026-12-16T03:04:17Z",
      expired: true,
      name: artifactName(BASE),
      run: 49_892_103_195,
      sameRepository: false,
    },
  ]);
});

/** The first artifact listed, without one field of its run or, for `expired`, of its own. */
const lacking = (field: string): unknown => {
  const own = Object.entries(FIRST_LISTED).filter(
    ([key]: readonly [string, unknown]) => key !== "expired" || key !== field,
  );
  const run = Object.entries(FIRST_LISTED.workflow_run).filter(
    ([key]: readonly [string, unknown]) => key !== field,
  );
  return Object.assign(Object.fromEntries(own), { workflow_run: Object.fromEntries(run) });
};

/** The artifacts `listArtifacts` reads from a listing of the ones given. */
const listing = async (artifacts: readonly unknown[]): Promise<ArtifactRef[]> => {
  const listed = await listArtifacts([artifactName(BASE)], answering(pagesOf(artifacts)));
  return listed;
};

test.each(["id", "repository_id", "head_repository_id", "head_branch", "expired"])(
  "an artifact GitHub lists without its %s is left out, and the others kept",
  async (field) => {
    expect(await listing([lacking(field), ...LISTED])).toEqual(await listing(LISTED));
  },
);
