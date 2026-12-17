// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  type ArtifactRef,
  type LocateContext,
  type Located,
  type Where,
  listArtifacts,
  locate,
  locateAll,
} from "../src/locate";
import { afterAll, expect, test } from "bun:test";
import { artifactName, locatedOutput, readLocated } from "../src/below";
import { dirWith, expectRefusal, removeDirs, sumOf } from "./pins-support";
import { RefusalError } from "../src/lib";
import { join } from "node:path/posix";
import { runOf } from "../src/run-context";

afterAll(removeDirs);

const THIS_RUN = 300;
const LATER_RUN = 250;
const EARLIER_RUN = 200;
const EARLIEST_RUN = 100;
const UNDATED_RUN = 260;
const BRANCH = "work/task";
const LOCATED_LAYERS = 3;

const BASE = { identity: sumOf("b"), key: "linux-x64-debug", layer: "base" } as const;
const ICU = { identity: sumOf("c"), key: "linux-x64-debug", layer: "icu" } as const;
const RELEASE_BASE = { identity: sumOf("d"), key: "linux-x64-release", layer: "base" } as const;
const PUBLISHED_BASE = `base@linux-x64-debug#${sumOf("b")}`;

/** An artifact of the base layer, left by a run of this repository on the branch, unless changed. */
const artifactOf = (changes: Partial<ArtifactRef> = {}): ArtifactRef => ({
  branch: changes.branch ?? BRANCH,
  createdAt: changes.createdAt ?? "2026-12-16T10:00:00Z",
  expired: changes.expired ?? false,
  name: changes.name ?? artifactName(BASE),
  run: changes.run ?? EARLIER_RUN,
  sameRepository: changes.sameRepository ?? true,
});

/** A run of this repository on a branch other than `main`, warm unless `cold` says otherwise. */
const onBranch = (
  artifacts: readonly ArtifactRef[],
  published: readonly string[] = [],
  cold = false,
): LocateContext => ({
  artifacts,
  branch: BRANCH,
  cold,
  onMain: false,
  published: new Set(published),
  run: THIS_RUN,
});

/** A run of this repository on `main`, warm unless `cold` says otherwise. */
const onMain = (
  artifacts: readonly ArtifactRef[],
  published: readonly string[] = [],
  cold = false,
): LocateContext => ({
  artifacts,
  branch: "main",
  cold,
  onMain: true,
  published: new Set(published),
  run: THIS_RUN,
});

test("an artifact of this run is taken first, on main and elsewhere", () => {
  const artifacts = [
    artifactOf({ createdAt: "2026-12-17T09:00:00Z", run: EARLIER_RUN }),
    artifactOf({ createdAt: "2026-12-17T08:00:00Z", run: THIS_RUN }),
  ];
  const fromThisRun: Where = { from: "artifact", run: THIS_RUN };
  expect(locate(BASE, onMain(artifacts, [PUBLISHED_BASE]))).toEqual(fromThisRun);
  expect(locate(BASE, onBranch(artifacts))).toEqual(fromThisRun);
});

test("on main, an artifact of an earlier run is never taken, and GHCR is", () => {
  const earlier = [artifactOf({ branch: "main", run: EARLIER_RUN })];
  expect(locate(BASE, onMain(earlier))).toBeUndefined();
  expect(locate(BASE, onMain(earlier, [PUBLISHED_BASE]))).toEqual({ from: "ghcr" });
});

test("elsewhere, the newest unexpired artifact of the branch comes before GHCR", () => {
  // One whose time of making is unknown counts as the oldest.
  const artifacts = [
    artifactOf({ createdAt: "", run: UNDATED_RUN }),
    artifactOf({ createdAt: "2026-12-15T10:00:00Z", run: EARLIEST_RUN }),
    artifactOf({ createdAt: "2026-12-16T10:00:00Z", run: EARLIER_RUN }),
    artifactOf({ createdAt: "2026-12-16T12:00:00Z", expired: true, run: LATER_RUN }),
  ];
  expect(locate(BASE, onBranch(artifacts, [PUBLISHED_BASE]))).toEqual({
    from: "artifact",
    run: EARLIER_RUN,
  });
  expect(locate(BASE, onBranch([], [PUBLISHED_BASE]))).toEqual({ from: "ghcr" });
});

test("elsewhere, GHCR is taken when every artifact is refused", () => {
  const refused = [
    artifactOf({ branch: "main" }),
    artifactOf({ sameRepository: false }),
    artifactOf({ expired: true }),
  ];
  expect(locate(BASE, onBranch(refused, [PUBLISHED_BASE]))).toEqual({ from: "ghcr" });
  expect(locate(BASE, onBranch(refused))).toBeUndefined();
});

test("an artifact of another branch, another head repository or an expired one is refused", () => {
  const otherBranch = onBranch([artifactOf({ branch: "main" })]);
  const fork = onBranch([artifactOf({ sameRepository: false })]);
  const expired = onBranch([artifactOf({ expired: true })]);
  const expiredOfThisRun = onMain([artifactOf({ expired: true, run: THIS_RUN })]);
  for (const context of [otherBranch, fork, expired, expiredOfThisRun]) {
    expect(locate(BASE, context)).toBeUndefined();
  }
});

test("a layer found nowhere is undefined, and refused among the layers below", () => {
  const otherLayer = [artifactOf({ name: artifactName(ICU), run: THIS_RUN })];
  const icuPublished = [`icu@linux-x64-debug#${sumOf("c")}`];
  expect(locate(BASE, onBranch(otherLayer))).toBeUndefined();
  expect(locate(BASE, onMain(otherLayer, icuPublished))).toBeUndefined();
  expect(() => locateAll([ICU, BASE], onBranch(otherLayer))).toThrow(artifactName(BASE));
});

test("a cold run takes only what this run built, never an earlier run's artifact or GHCR", () => {
  const earlier = [artifactOf({ run: EARLIER_RUN }), artifactOf({ branch: "main" })];
  const built = [...earlier, artifactOf({ run: THIS_RUN })];
  for (const runOn of [onBranch, onMain]) {
    expect(locate(BASE, runOn(earlier, [PUBLISHED_BASE]))).toBeDefined();
    expect(locate(BASE, runOn(earlier, [PUBLISHED_BASE], true))).toBeUndefined();
    expect(() => locateAll([BASE], runOn(earlier, [PUBLISHED_BASE], true))).toThrow(
      artifactName(BASE),
    );
    expect(locate(BASE, runOn(built, [PUBLISHED_BASE], true))).toEqual({
      from: "artifact",
      run: THIS_RUN,
    });
  }
});

test("a pull request's run is on the branch it comes from, not on its merge ref", () => {
  const pullRequest = {
    GITHUB_HEAD_REF: BRANCH,
    GITHUB_REF: "refs/pull/12/merge",
    GITHUB_REF_NAME: "12/merge",
    GITHUB_RUN_ID: "8",
  };
  const noHead = {
    GITHUB_HEAD_REF: "",
    GITHUB_REF: `refs/heads/${BRANCH}`,
    GITHUB_REF_NAME: BRANCH,
    GITHUB_RUN_ID: "9",
  };
  expect(runOf(pullRequest)).toEqual({ branch: BRANCH, onMain: false, run: 8 });
  expect(runOf(noHead)).toEqual({ branch: BRANCH, onMain: false, run: 9 });
});

test("the run is read from the variables the Actions runner sets", () => {
  const main = { GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main", GITHUB_RUN_ID: "4989" };
  const branch = {
    GITHUB_REF: `refs/heads/${BRANCH}`,
    GITHUB_REF_NAME: BRANCH,
    GITHUB_RUN_ID: "7",
  };
  const noRun = { GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main" };
  const badRun = { GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main", GITHUB_RUN_ID: "x" };
  expect(runOf(main)).toEqual({ branch: "main", onMain: true, run: 4989 });
  expect(runOf(branch)).toEqual({ branch: BRANCH, onMain: false, run: 7 });
  expect(() => runOf(noRun)).toThrow(RefusalError);
  expect(() => runOf(badRun)).toThrow(RefusalError);
});

/** Two artifacts as GitHub's list of a repository's artifacts gives them. */
const LISTED = [
  {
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
  },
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

test("an artifact GitHub lists without its run, branch or expiry is left out, and the others kept", async () => {
  const incomplete = [
    { expired: false, name: artifactName(BASE) },
    { name: artifactName(BASE), workflow_run: { head_branch: BRANCH, id: 1 } },
    { expired: false, name: artifactName(BASE), workflow_run: { head_branch: "", id: 1 } },
  ];
  const listing = async (artifacts: readonly unknown[]): Promise<ArtifactRef[]> => {
    const listed = await listArtifacts([artifactName(BASE)], answering(pagesOf(artifacts)));
    return listed;
  };
  expect(await listing([...incomplete, ...LISTED])).toEqual(await listing(LISTED));
});

/** Each `name=value` line of step outputs, by name. */
const outputsOf = (text: string): Map<string, string> =>
  new Map(
    text.split("\n").map((line): [string, string] => {
      const [name = "", ...value] = line.split("=");
      return [name, value.join("=")];
    }),
  );

const LOCATED: readonly Located[] = [
  { below: BASE, where: { from: "artifact", run: EARLIER_RUN } },
  { below: ICU, where: { from: "artifact", run: EARLIER_RUN } },
  { below: RELEASE_BASE, where: { from: "ghcr" } },
];

test("the outputs name the artifacts to take from each run, and whether GHCR is needed", () => {
  const outputs = outputsOf(locatedOutput(LOCATED));
  expect(JSON.parse(outputs.get("runs") ?? "")).toEqual([
    {
      names: [artifactName(BASE), artifactName(ICU)],
      pattern: `{${artifactName(BASE)},${artifactName(ICU)}}`,
      run: EARLIER_RUN,
    },
  ]);
  expect(outputs.get("ghcr")).toBe("true");
  expect(JSON.parse(outputs.get("located") ?? "")).toHaveLength(LOCATED_LAYERS);
  expect(locatedOutput([])).toBe("located=[]\nruns=[]\nghcr=false");
});

test("the layers located are read back from the output written into a file", async () => {
  const located = outputsOf(locatedOutput(LOCATED)).get("located") ?? "";
  const dir = await dirWith({ "located.json": located });
  expect(await readLocated(join(dir, "located.json"))).toEqual([...LOCATED]);
  const unplaced = await dirWith({ "located.json": JSON.stringify([{ below: BASE }]) });
  await expectRefusal(readLocated(join(unplaced, "located.json")), ["where it is stored"]);
});
