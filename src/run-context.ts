// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * The workflow run a job belongs to, read from the variables the Actions runner sets: its number,
 * the branch it is on, and whether that branch is `main`.
 */

import { RefusalError } from "./lib";

/** The run a job belongs to. */
export interface RunContext {
  readonly onMain: boolean;
  readonly run: number;
  readonly branch: string;
}

const RUN_ID = /^[1-9][0-9]*$/u;

/** A variable the Actions runner sets, refused when absent. */
const variableOf = (
  variables: Readonly<Record<string, string | undefined>>,
  name: string,
): string => {
  const value = variables[name] ?? "";
  if (value === "") {
    throw new RefusalError(`${name} is not set: run this in a GitHub Actions job, or set it`);
  }
  return value;
};

/**
 * The branch a run is on. A pull request's run has its merge ref, `<number>/merge`, as
 * `GITHUB_REF_NAME`, while GitHub records the source branch as the `head_branch` of its
 * artifacts; `GITHUB_HEAD_REF` holds that branch, and is empty or unset in other runs.
 */
const branchOf = (variables: Readonly<Record<string, string | undefined>>): string => {
  const head = variables["GITHUB_HEAD_REF"] ?? "";
  if (head !== "") {
    return head;
  }
  return variableOf(variables, "GITHUB_REF_NAME");
};

/** The run a job belongs to, from the variables the Actions runner sets. */
export const runOf = (variables: Readonly<Record<string, string | undefined>>): RunContext => {
  const id = variableOf(variables, "GITHUB_RUN_ID");
  if (!RUN_ID.test(id)) {
    throw new RefusalError(`GITHUB_RUN_ID must be a run's number, not ${JSON.stringify(id)}`);
  }
  return {
    branch: branchOf(variables),
    onMain: variableOf(variables, "GITHUB_REF") === "refs/heads/main",
    run: Number(id),
  };
};
