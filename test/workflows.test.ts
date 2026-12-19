// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { Glob, YAML, file } from "bun";
import { PLATFORMS, variantsOf } from "../src/platform";
import { expect, test } from "bun:test";
import { BUILD_PATHS } from "../src/build-paths";
import { isTable } from "../src/toml-table";
import { join } from "node:path/posix";

const ROOT = join(import.meta.dir, "..");
const EXPRESSION = "${{";

/** The probe jobs of the Windows platforms, which every workflow run starts with. */
const PROBES_AT_LEAST = 2;

/** The table under `key`, or an empty one when there is none. */
const tableUnder = (value: unknown, key: string): Readonly<Record<string, unknown>> => {
  if (!isTable(value)) {
    return {};
  }
  const { [key]: found } = value;
  if (!isTable(found)) {
    return {};
  }
  return found;
};

/** A workflow's jobs whose `runs-on` is a literal label, as `<file> <job id>` and the label. */
const runnersIn = (path: string, text: string): [string, string][] => {
  const jobs = tableUnder(YAML.parse(text), "jobs");
  return Object.entries(jobs).flatMap(([id, job]: readonly [string, unknown]) => {
    const { "runs-on": runsOn } = tableUnder({ job }, "job");
    if (typeof runsOn !== "string" || runsOn.startsWith(EXPRESSION)) {
      return [];
    }
    return [[`${path} ${id}`, runsOn]];
  });
};

/** Every job of the workflows whose `runs-on` is a literal label. */
const jobRunners = async (): Promise<[string, string][]> => {
  const paths = await Array.fromAsync(new Glob(".github/workflows/*.yml").scan({ cwd: ROOT }));
  const texts = await Promise.all(
    paths.map(async (path) => {
      const text = await file(join(ROOT, path)).text();
      return text;
    }),
  );
  return paths.flatMap((path, index) => runnersIn(path, texts[index] ?? ""));
};

/** The runner of the platform a job id names at its end, such as `probe-windows-x64`. */
const runnerOfJob = (job: string): string[] =>
  Object.values(PLATFORMS)
    .filter((platform) => job.endsWith(`-${platform.id}`))
    .map((platform) => platform.runner);

test("every job named for a platform runs on that platform's runner", async () => {
  const runners = await jobRunners();
  const named = runners.flatMap(([job, runner]: readonly [string, string]) =>
    runnerOfJob(job).map((want) => ({ job, runner, want })),
  );
  expect(named.length).toBeGreaterThanOrEqual(PROBES_AT_LEAST);
  for (const { job, runner, want } of named) {
    expect(`${job}: ${runner}`).toBe(`${job}: ${want}`);
  }
});

test("no workflow spells a fixed build directory: the jobs read them from the build code", async () => {
  const paths = await Array.fromAsync(new Glob(".github/workflows/*.yml").scan({ cwd: ROOT }));
  const texts = await Promise.all(
    paths.map(async (path) => {
      const text = await file(join(ROOT, path)).text();
      return text;
    }),
  );
  const fixed = Object.values(BUILD_PATHS).flatMap((dirs) => [dirs.prefix, dirs.tools, dirs.work]);
  const spelled = paths.flatMap((path, index) =>
    fixed.filter((dir) => (texts[index] ?? "").includes(dir)).map((dir) => `${path}: ${dir}`),
  );
  expect(spelled).toEqual([]);
});

/** A workflow file, parsed. */
const workflowOf = async (path: string): Promise<unknown> => {
  const text = await file(join(ROOT, path)).text();
  return YAML.parse(text);
};

/** The choices a workflow offers for one input when started by hand, or none. */
const choicesOf = (workflow: unknown, input: string): unknown => {
  const dispatch = tableUnder(tableUnder(workflow, "on"), "workflow_dispatch");
  const { options } = tableUnder(tableUnder(dispatch, "inputs"), input);
  return options;
};

/** The strings of a list, sorted; nothing when it is not a list of strings. */
const sortedTexts = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string").toSorted();
};

const PLATFORM_IDS = Object.values(PLATFORMS).map((platform) => platform.id);

test.each(PLATFORM_IDS)(
  "the workflow of %s offers all of its variants, and only its own, when started by hand",
  async (platform) => {
    const workflow = await workflowOf(`.github/workflows/${platform}.yml`);
    const variants = variantsOf(platform).map((variant) => variant.id);
    expect(choicesOf(workflow, "variant")).toEqual(["all", ...variants]);
  },
);

test.each(PLATFORM_IDS)("the workflow of %s builds that platform alone", async (platform) => {
  const workflow = await workflowOf(`.github/workflows/${platform}.yml`);
  const jobs = Object.values(tableUnder(workflow, "jobs"));
  expect(jobs.map((job) => tableUnder(job, "with")["platform"])).toEqual([platform]);
});

test("the shared and cold workflows offer every platform when started by hand", async () => {
  const [shared, cold] = await Promise.all([
    workflowOf(".github/workflows/shared.yml"),
    workflowOf(".github/workflows/cold.yml"),
  ]);
  expect(sortedTexts(choicesOf(shared, "platform"))).toEqual(["all", ...PLATFORM_IDS].toSorted());
  expect(sortedTexts(choicesOf(cold, "platform"))).toEqual(PLATFORM_IDS.toSorted());
});
