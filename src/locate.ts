// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/**
 * Where a layer of a known identity is stored: in an artifact of this run, in an artifact of an
 * earlier run of the same branch, or in GHCR. A layer job looks when it runs, not when the
 * run was planned: the job that would have built a layer below may have stopped early because
 * the layer was stored already, and then it left no artifact in this run.
 *
 * GHCR holds only layers that `main`'s workflow built and signed, and each is taken only once
 * its attestation verifies, so every branch may read it. On `main` only what `main` itself made
 * is used: this run's artifacts, then GHCR, never an earlier run's artifact. On another branch,
 * where nothing is pushed, an artifact of an earlier run comes before GHCR, and is taken only
 * when that run was on the same branch of this repository: a run of a fork's pull request has
 * its head in another repository, and must never supply a layer.
 */

import { type Below, artifactName } from "./below";
import { CommandFailedError, RefusalError, mapInBatches, run as runCommand } from "./lib";
import { type RetryOptions, retrying, retryingOnly } from "./retry";
import { SOURCE_REPOSITORY, publishedIdentities } from "./oci";
import { fieldOf, itemsOf, textAt } from "./sbom/json";
import { readingGhcr } from "./publish/ghcr";

/** An artifact GitHub holds, with what is known of the run that uploaded it. */
export interface ArtifactRef {
  readonly name: string;
  readonly run: number;
  readonly branch: string;
  /** Whether the run's head repository is this repository, and not a fork. */
  readonly sameRepository: boolean;
  readonly expired: boolean;
  readonly createdAt: string;
}

/** The run that looks, and what it can see. */
export interface LocateContext {
  readonly onMain: boolean;
  readonly run: number;
  readonly branch: string;
  readonly artifacts: readonly ArtifactRef[];
  /** `<layer>@<key>#<identity>` of each layer in GHCR whose attestation verifies. */
  readonly published: Readonly<Set<string>>;
}

/** Where a layer is taken from. */
export type Where = { readonly from: "ghcr" } | { readonly from: "artifact"; readonly run: number };

/** A layer, and where it is stored. */
export interface Located {
  readonly below: Below;
  readonly where: Where;
}

/** The run a job belongs to. */
export type RunContext = Pick<LocateContext, "onMain" | "run" | "branch">;

/** Where a run looks for layers: artifacts, GHCR, or both. */
export interface Looks {
  readonly artifacts: boolean;
  readonly published: boolean;
}

const NONE = 0;
const FIRST = 0;
const ONE = 1;
const RUN_ID = /^[1-9][0-9]*$/u;
/** The most artifacts one page of GitHub's API lists. */
const PER_PAGE = 100;
/** How many names are looked up at once: each is a request to GitHub's API. */
const LIST_AT_ONCE = 4;

/** The time an artifact was made, in milliseconds, for ordering. */
const madeAt = (artifact: ArtifactRef): number => Date.parse(artifact.createdAt);

/** The artifacts of earlier runs made on this branch of this repository, newest first. */
const earlierRuns = (usable: readonly ArtifactRef[], context: Readonly<LocateContext>): Where[] =>
  usable
    .filter((artifact) => artifact.sameRepository && artifact.branch === context.branch)
    .toSorted((left, right) => madeAt(right) - madeAt(left))
    .map((artifact) => ({ from: "artifact", run: artifact.run }));

/** Where a layer may be taken from when no artifact of this run holds it, best first. */
const elsewhere = (
  layer: Below,
  usable: readonly ArtifactRef[],
  context: Readonly<LocateContext>,
): Where[] => {
  const ghcr: Where[] = [];
  if (context.published.has(`${layer.layer}@${layer.key}#${layer.identity}`)) {
    ghcr.push({ from: "ghcr" });
  }
  if (context.onMain) {
    return ghcr;
  }
  return [...earlierRuns(usable, context), ...ghcr];
};

/** Every place a layer may be taken from by the run that looks, best first. */
const placesOf = (layer: Below, context: Readonly<LocateContext>): Where[] => {
  const name = artifactName(layer);
  const usable = context.artifacts.filter(
    (artifact) => artifact.name === name && !artifact.expired,
  );
  const thisRun: Where[] = usable
    .filter((artifact) => artifact.run === context.run)
    .map(() => ({ from: "artifact", run: context.run }));
  return [...thisRun, ...elsewhere(layer, usable, context)];
};

/** Where a layer is stored for the run that looks, or `undefined` when it is stored nowhere. */
export const locate = (layer: Below, context: Readonly<LocateContext>): Where | undefined =>
  placesOf(layer, context).at(FIRST);

/** Whether a layer is stored where the run that looks may take it from. */
export const isStored = (layer: Below, context: Readonly<LocateContext>): boolean =>
  placesOf(layer, context).length > NONE;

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

/** The run a job belongs to, from the variables the Actions runner sets. */
export const runOf = (variables: Readonly<Record<string, string | undefined>>): RunContext => {
  const id = variableOf(variables, "GITHUB_RUN_ID");
  if (!RUN_ID.test(id)) {
    throw new RefusalError(`GITHUB_RUN_ID must be a run's number, not ${JSON.stringify(id)}`);
  }
  return {
    branch: variableOf(variables, "GITHUB_REF_NAME"),
    onMain: variableOf(variables, "GITHUB_REF") === "refs/heads/main",
    run: Number(id),
  };
};

/** How `listArtifacts` reaches GitHub's API. */
export interface ListDeps {
  readonly run?: (cmd: readonly string[]) => Promise<string>;
  readonly retry?: Readonly<RetryOptions>;
}

/** One artifact of GitHub's answer, refused unless it names its run, the run's head and expiry. */
const artifactRefOf = (entry: unknown): ArtifactRef => {
  const workflowRun = fieldOf(entry, "workflow_run");
  const expired = fieldOf(entry, "expired");
  const ids = ["id", "repository_id", "head_repository_id"].map((key) => fieldOf(workflowRun, key));
  const [id, repository, head] = ids;
  const branch = textAt(workflowRun, "head_branch");
  if (
    typeof expired !== "boolean" ||
    typeof id !== "number" ||
    !ids.every((value) => Number.isSafeInteger(value)) ||
    branch === ""
  ) {
    throw new RefusalError(
      `GitHub listed the artifact ${JSON.stringify(textAt(entry, "name"))} without its run, branch and expiry`,
    );
  }
  return {
    branch,
    createdAt: textAt(entry, "created_at"),
    expired,
    name: textAt(entry, "name"),
    run: id,
    sameRepository: repository === head,
  };
};

const isCommandFailure = (error: unknown): boolean => error instanceof CommandFailedError;

/** The artifacts of the platform's repository with one name, read through every page. */
const artifactsNamed = async (name: string, deps: Readonly<ListDeps>): Promise<ArtifactRef[]> => {
  const { run: runner = runCommand } = deps;
  const path = `repos/${SOURCE_REPOSITORY}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=${String(PER_PAGE)}`;
  const text = await retrying(
    `listing the artifacts named ${name}`,
    async () => {
      const printed = await runner(["gh", "api", "--paginate", "--slurp", path]);
      return printed;
    },
    retryingOnly(isCommandFailure, deps.retry),
  );
  return itemsOf(JSON.parse(text)).flatMap((page) =>
    itemsOf(fieldOf(page, "artifacts")).map((entry) => artifactRefOf(entry)),
  );
};

/**
 * Every artifact of the platform's repository that has one of the names, from GitHub's API.
 * Each request is tried again when gh fails, as it does when GitHub's API cannot be reached; gh
 * reads its token from `GH_TOKEN`.
 */
export const listArtifacts = async (
  names: readonly string[],
  deps: Readonly<ListDeps> = {},
): Promise<ArtifactRef[]> => {
  const listed = await mapInBatches(names, LIST_AT_ONCE, async (name) => {
    const found = await artifactsNamed(name, deps);
    return found;
  });
  return listed.flat();
};

/** The artifacts of the layers, when the run looks at artifacts. */
const artifactsOf = async (
  layers: readonly Below[],
  looks: Readonly<Looks>,
): Promise<ArtifactRef[]> => {
  if (!looks.artifacts) {
    return [];
  }
  const listed = await listArtifacts(layers.map((layer) => artifactName(layer)));
  return listed;
};

/** The context of a run that sees the artifacts and published layers given. */
const contextOf = (
  running: Readonly<RunContext>,
  artifacts: readonly ArtifactRef[],
  published: Readonly<Set<string>>,
): LocateContext => ({
  artifacts,
  branch: running.branch,
  onMain: running.onMain,
  published,
  run: running.run,
});

/**
 * What a run can see of the layers given: their artifacts, and those of them in GHCR that no
 * artifact it may take holds. GHCR is read only for those, since each layer read there
 * costs a request to GHCR and one to GitHub to verify its attestation.
 */
export const contextFor = async (
  layers: readonly Below[],
  running: Readonly<RunContext>,
  looks: Readonly<Looks>,
): Promise<LocateContext> => {
  const artifacts = await artifactsOf(layers, looks);
  const seen = contextOf(running, artifacts, new Set());
  const wanted = new Map(
    layers
      .filter((layer) => !isStored(layer, seen))
      .map((layer) => [`${layer.layer}@${layer.key}`, layer.identity]),
  );
  if (!looks.published || wanted.size === NONE) {
    return seen;
  }
  const published = await readingGhcr("finding the published layers", async () => {
    const found = await publishedIdentities({ wanted });
    return found;
  });
  return contextOf(running, artifacts, published);
};

/** Each layer and where it is stored, refused when any is stored nowhere. */
export const locateAll = (
  layers: readonly Below[],
  context: Readonly<LocateContext>,
): Located[] => {
  const missing = layers.filter((below) => !isStored(below, context));
  if (missing.length > NONE) {
    throw new RefusalError(
      `these layers are stored nowhere this run may take them from: ${missing.map((below) => artifactName(below)).join(", ")}`,
    );
  }
  return layers.flatMap((below) =>
    placesOf(below, context)
      .slice(FIRST, ONE)
      .map((where) => ({ below, where })),
  );
};

/** Where each layer below is stored, looking everywhere; refused when any is stored nowhere. */
export const locateBelow = async (
  below: readonly Below[],
  running: Readonly<RunContext>,
): Promise<Located[]> => {
  const context = await contextFor(below, running, { artifacts: true, published: true });
  return locateAll(below, context);
};

/**
 * `stored=true` when a layer is stored where this run may take it from, else `stored=false`: the
 * last look a layer job takes before it builds, since another job may have stored the layer
 * after the run was planned.
 */
export const storedNow = async (layer: Below, running: Readonly<RunContext>): Promise<string> => {
  const context = await contextFor([layer], running, { artifacts: true, published: true });
  return `stored=${String(isStored(layer, context))}`;
};
