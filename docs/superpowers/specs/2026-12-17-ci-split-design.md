# CI split by platform: builds that run apart, resume, and publish apart

This design replaces the build, nightly and cold-rebuild parts of
[the platform's design](2026-12-09-zganda-platform-design.md): its nightly, its "all or nothing"
rule, its bump pull request builds and its blocked platforms. Everything else there stands. The
work that builds this design also rewrites those parts of it in place.

## Why

One workflow builds 15 variants on 5 platforms today. Measured over six runs, 15 to 17 December
2026:

- A layer waits for the layer before it on every platform. In run 49892103194, macOS waited 57
  minutes and then 124 minutes for Windows x64. Its own work up to `qt-rest` is about 2 h 20 min,
  and after 6 hours it was at `qt-declarative`.
- Nothing is kept between pushes. Every push builds everything again.
- A failed layer fails every layer above it. One run had 94 failed jobs, of which about 17 had a
  cause of their own. Failed jobs cannot be run again until the whole run ends.
- Peak use was about 20 runners, which is the organisation's limit. The median queue time was 0.
- `qtpdf`, `kde` and the smoke test have not yet passed on any platform in those runs.

Median minutes for one job of each layer:

| Layer | macOS arm64 | Linux arm64 | Linux x64 | Windows x64 | Windows arm64 |
| --- | --- | --- | --- | --- | --- |
| toolchain | 3 | 4 | 5 | 9 | 11 |
| base | 13 | 6 | 7 | 13 | 26 |
| icu | 3 | 2 | 3 | 8 | 11 |
| media | 9 | 6 | 8 | 17 | 26 |
| qt-tools-base | 19 | 13 | 19 | 77 | 54 |
| qt-tools-rest | 43 | 26 | 38 | 167 | 123 |
| qt-base | 12 | 9 | 12 | 40 | 40 |
| qt-declarative | 32 | 16 | 24 | none yet | 72 |
| qt-rest | 10 | 4 | 6 | none yet | 23 |

Several cells rest on one or two jobs. A build of everything is about 35 job-hours up to `qt-rest`,
taking Windows x64 to be like Windows arm64 where it has no figure.

## Goals

- As many platforms and variants as possible publish each day.
- A failure costs one layer of one variant, and the next try starts from that layer.
- Each platform can be started, watched and retried without the others.
- About 10 runners busy at most. This is a target: 5 or 15 for an hour is fine.

## Not goals

- Any change to zganda's own repository, its workflows or its rules for pull requests. This design
  is for zganda-platform alone.
- Every variant at the same versions at the same time.
- Finding a broken build before it merges.
- Paid or self-hosted runners.

It has failed if one platform can hold back another, if a retry builds again what was already
built, or if a layer is published that was not built and signed on `main`.

## Approaches considered

- **A chain per variant, saved after every layer: chosen by the developer.** Five workflows over
  one shared definition. More small jobs, each with its setup time, and signing moves to a shared
  file.
- **One long job per variant.** Least setup, but Windows comes near the 6-hour limit of a job, and
  a late failure builds everything again.
- **One workflow without the wait between platforms.** The smallest change, but a platform cannot
  be run again until the whole run ends.

## What the developer decided

1. What variants share is built about 8 hours before it is needed.
2. Each platform has its own workflow: `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`
   and `macos-arm64`.
3. Each variant publishes alone. One that fails keeps its last good release.
4. The builds are spread over 24 hours, with about 10 runners busy at most.
5. A pull request runs the quick checks only. The scheduled builds find broken updates.
6. Every workflow can also be started by hand.
7. Steps are retried, to give each run the highest chance of success.
8. Linux builds take their apt packages from one snapshot of Ubuntu's archive per day.

## Workflows

| File | Started by | Does |
| --- | --- | --- |
| `shared.yml` | schedule, hand | `fonts`, `dictionaries`, and each platform's host tools |
| `windows-x64.yml` and four like it | schedule, hand | One platform: calls `platform.yml` |
| `platform.yml` | call | Probe, plan, the host tools if missing, then every variant |
| `tools.yml` | call | One platform's host tools |
| `variant.yml` | call | One variant: its layers, smoke test, SBOMs and release |
| `layer.yml` | call | One layer: build, then publish |
| `smoke.yml` | call | One variant's smoke test, as today |
| `publish.yml` | call | Pushes, signs and verifies one layer or one variant's index |
| `cold.yml` | schedule, hand | Rebuilds one platform from nothing and compares |
| `checks.yml`, `renovate.yml`, `stall.yml` | as today | `checks.yml` is the whole of a pull request's CI |

`build.yml` and `nightly.yml` go. Nothing builds on a push or a pull request.

**Host tools** are, for one platform: `toolchain`, then `base` and `icu` of the baseline release
variant, then `qt-tools-base` and `qt-tools-rest`. The LLVM signature check of that platform's
files runs before `toolchain` is built.

**A variant's chain** is `base`; `icu` and `media` together; `qt-base`; `qt-declarative`;
`qt-rest`; `qtpdf` and `kde` together; the smoke test and the SBOMs; the release. No variant waits
for another.

**Started by hand**, `shared.yml` and `cold.yml` take a platform and the platform workflows take a
variant, each with "all" as the default where that has a meaning; `cold.yml` requires one platform.

## Saving and resuming

- The plan computes each layer's identity, as today, and builds only what is not already stored.
- On `main`, a layer is pushed to GHCR and signed as soon as it is built. A later job, run or day
  takes it from there.
- On another branch nothing is pushed or released. The plan also accepts a layer artifact of the
  same identity left by an earlier run of the same branch. No pull request makes layer artifacts,
  so code from a fork can never supply one. `main` never uses artifacts of earlier runs.
- Just before it builds, a layer job looks in GHCR again and stops, successful, if the layer has
  arrived since the plan. Two workflows that need the same tools then do not both build them.
- **The shared run is a head start, not a gate.** Qt's host tools must be of the version of the Qt
  being built, so a platform cannot use older tools when the new ones failed. Its own run builds
  them instead, and builds `fonts` and `dictionaries` too when they are missing.
- Jobs that would build the same layer at the same identity, in whatever workflow, wait for each
  other in one concurrency group, so the later ones find it stored.

## Ubuntu packages

A Linux layer's identity holds the versions of the apt packages it uses, so an update during the
day would make finished layers useless to later runs. Every Linux job therefore takes its packages
from `snapshot.ubuntu.com`, as the archive was at the latest 05:00 UTC that has passed. The plan
works the time out once and hands it to every job of its run, so a run that crosses 05:00 keeps
its own. The identity holds the versions, as today, and not the time: a day without updates
rebuilds nothing. Packages still carry no version in the pins. The service has answered some
requests with 503 this year, so its downloads are retried like the others.

## Retries

- Steps that use the network (apt, mise, source downloads, GHCR, signing) try several times with a
  growing wait.
- Compilation is not retried within a job: a real failure would take twice as long to report.
- Each workflow has a second start later in the day. It builds only what is missing, and ends
  within minutes when nothing is. This covers what no step can retry, such as pulling the job's
  container.
- No workflow runs another's failed jobs again. The `workflow_run` trigger, which would do it at
  once, is refused by zizmor, and this repository suppresses no audit; a scheduled job could do it,
  but would add nothing to a second start.

## The day, in UTC

| Start | Workflow | Runners at most |
| --- | --- | --- |
| 01:17 | `cold.yml`, one platform a day, Monday to Friday | 8 |
| 04:17 | `renovate.yml` | 1 |
| 05:17 | `shared.yml` | 7 at first, then 2 |
| 08:17 | `macos-arm64.yml` | 4 |
| 10:17 | `linux-arm64.yml` | 8 |
| 12:17 | `linux-x64.yml` | 8 |
| 13:17 | `shared.yml`, second start | 0 if nothing is missing |
| 14:17 | `windows-arm64.yml` | 4 |
| 18:17 | `windows-x64.yml` | 6 |
| 22:17 | macOS and both Linux, second start | 0 if nothing is missing |
| 00:17 | both Windows, second start | 0 if nothing is missing |

`stall.yml` runs at 03:47, after every second start has had time to finish a short retry.

Windows has the 8-hour head start, since its tools take up to 4 h 40 min. macOS and Linux tools
take one to one and a half hours, so those platforms start sooner. Two starts of one workflow on
one branch never overlap: each waits its turn, under `queue: max`, since by default a third start
would cancel the one that waits. The times are first values, to be moved once `qtpdf`, `kde` and the
smoke test have been timed.

## Publishing

- A variant is released when its layers are stored and signed, its smoke test passed and its SBOMs
  are valid. Its tag moves last. Nothing about any other variant is considered.
- A variant whose layers did not change gets no new index, as today.
- `publish.yml` on `refs/heads/main` becomes the one signer that consumers accept, for layers and
  indexes, in place of `nightly.yml`. A certificate names the file that defines the signing
  job, also when that file is called by another. The job that builds never holds the right to push
  or sign.
  Nothing has been published yet, so nothing moves over.
- Each platform's run records its result for every variant. `stall.yml` fails and names each
  variant that has not passed for 36 hours, and each platform whose run has not reported for 36
  hours.
- A cold rebuild that differs records the layer and its identity, and holds only the variants that
  use that layer at that identity. The hold ends when a later cold run reproduces the layer, or by
  itself when the layer's identity changes. A layer with nothing stored to compare with is named in
  the summary and neither holds nor clears. `fonts` and `dictionaries` are compared in the Linux
  x64 cold run.
- `blocked.toml` and its code go. A platform that cannot build keeps its last release by itself,
  and the stall check names it.
- `docs/CONSUMING.md` says that variants may be at different versions, and names the new signer.

## Fewer rebuilds

A file of build code that serves one operating system alone counts only in that system's
identities, so a fix for Windows does not rebuild Linux and macOS. A file wrongly placed would let
a stale layer be reused, so a file counts for every system unless it is plainly for one.

## Faults to fix in the same work

- **Windows x64 runs out of disk.** In run 49892103194 both release builds of `qt-base` failed
  while installing, and the runner reported no space left on C:, where the prefix is. The prefix
  path must stay as it is, since it is written into the files built. Removing preinstalled software
  the build does not use is preferred to linking the prefix to D:, because a tool that resolves the
  link would record the wrong path.
- **Windows x64 builds the host tools four times slower than Linux x64.** Find out why, in one
  short investigation, and fix it if the fix is a setting. Otherwise record what was found.

## Landing it

The work goes on the branch that holds the rest of the platform, in the same single pull request.
That pull request needs the quick checks, the local gate and the developer's approval, and no
longer a complete build: GitHub starts a workflow by hand only once its file is on `main`. After it
lands, the workflows are started by hand in the order of the day, and fixes follow as small pull
requests.

## Left to the builder

- The shape of the plan's output and of the status records.
- How the source files are sorted by operating system.
- Number of tries and waits, job time limits, and cron minutes.
- Which existing tests change. New tests cover the plan for one platform, the decision for one
  variant, and which artifacts may be reused; no test repeats the workflow files' text.
