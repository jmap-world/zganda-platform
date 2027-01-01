# Follow-ups after the first full release: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to
> implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close everything still open after every variant was released from `8258047`, so that the
platform keeps itself up to date and zganda can adopt it.

**Architecture:** Checks that change nothing go first. Updates that rebuild no layer land next, one
at a time. Everything that gives every layer a new identity is collected into one batch, so that the
platforms are rebuilt once. Renovate is allowed to merge only after that.

**Tech Stack:** Bun and TypeScript, GitHub Actions, Renovate, Rust with CXX-Qt for the smoke program.

**Spec:** `docs/superpowers/specs/2026-12-17-ci-split-design.md`. This plan finishes Tasks 37 and 38
of `docs/superpowers/plans/2026-12-17-ci-split.md` and replaces their open steps.

## Global Constraints

- A change to a `BUILD_CODE` file, or to anything else in every layer's identity, rebuilds all 66
  layers. Compare all identities with `main` before every pull request and state the result in it.
- No patch, dependency, tolerance or design change without the developer's approval. Questions go
  to the developer one at a time.
- Signed commits, never squashed, amended or force-pushed. A pull request lands by a local
  fast-forward push of the reviewed commit, after its checks pass on that commit.
- `fish -c 'just ci'` passes after the last commit of each branch.
- Nothing is deleted on GitHub or on disk without the developer's word.

## Where things stand on 23 December 2026

| Item | State |
| --- | --- |
| Releases | All seven variants, 9 of 9 smoke checks each |
| Cold builds | Already one platform a day. No run has yet compared a whole platform: the last two finished runs failed, windows-x64 on defects since fixed and macos-arm64 for want of runners. windows-arm64 was running on `8258047` |
| Renovate pull requests | 10 open. Seven pass. #19, #20 and #21 fail because each moves one CXX-Qt crate and the three must share a revision |
| Merging by Renovate | Off (`PLATFORM_AUTOMERGE`). `renovate.json` also says `squash`, which this project does not use |
| Stall check | Failed daily up to the last run seen, before every variant was released |

## Review Focus

- A Renovate update that passes `checks.yml` but breaks a layer build: `main` must still be
  releasable, and the failure must be reported by the next scheduled run (Task 6).
- A partial update of crates that share a revision: it must not be offered (Task 2).
- A cold run cut short for want of a runner: it must not be read as a layer that differs (Task 3).
- A second copy of a library inside Qt6Pdf that links without an error (Task 1).
- A stall check that stays red for a reason nobody reads (Task 5).

---

### Task 1: Two checks on what was released

Changes nothing. Sonnet.

- [x] **Step 1: Qt6Pdf's symbols.** Download the released debug `qtpdf` and `base` layers for
  windows-x64 and macos-arm64. With the pinned `llvm-nm`, list the defined external symbols of
  Qt6Pdf's archive that the prefix's FreeType, libpng, libjpeg, zlib and HarfBuzz archives also
  define.
  Expected: none for FreeType, libpng and libjpeg. zlib is renamed by Chromium (`Cr_z_`).
  Found none of FreeType, libpng, libjpeg, zlib or HarfBuzz; lcms2 and OpenJPEG stay, as the
  register says.
- [x] **Step 2: FFmpeg's flags.** In the media build logs of the released layers, and in
  `config.mak` where a log does not show it, find whether each flag removed by
  `patches/ffmpeg/0001-use-only-the-flags-the-build-is-given.patch` could be added on macOS or
  Windows: `-fomit-frame-pointer`, `-Wl,--as-needed`, `-Wl,-z,noexecstack`, `-O*`,
  `-fno-math-errno`, `-fno-signed-zeros`.
  Expected: the two ELF linker flags are refused by both linkers, so their hunk does nothing now
  that Linux is not built. If so it goes to Task 4; the other hunks stay.
  The ELF linker hunk did nothing on either platform and was removed; the other hunks are needed.
- [x] **Step 3:** Record both results in `docs/REGISTER.md` where a row covers them. Anything
  unexpected goes to the developer before a fix.

### Task 2: The Renovate pull requests that rebuild nothing

**Files:** `renovate.json`, `test/renovate.test.ts`, `smoke/Cargo.toml`, `smoke/Cargo.lock`

- [x] **Step 1: Sort the ten by identity.** For each branch, compare all 66 identities with `main`.
  Expected to change none: #19, #20, #21, #22, #23, #41. To be found out: #28, #37, #42, #43.
  Those that change any go to Task 4.
  Only #42 and #43 changed identities.
- [x] **Step 2: Group CXX-Qt.** Failing test first: the three packages `cxx-qt`, `cxx-qt-build` and
  `cxx-qt-lib` match one package rule with `groupName: "CXX-Qt"`. Then add the rule.
- [x] **Step 3: Land the updates that change no layer,** one at a time, signed and by fast-forward.
  Renovate then replaces #19 to #21 with one pull request; if its checks pass, dispatch
  `windows-arm64` and `macos-arm64` with `full` on its branch, since only the smoke tests exercise
  the crates. Land it when they pass.
  CXX-Qt landed as #51 with Renovate's image. Its macOS debug smoke job never ran to an end.

### Task 3: Cold builds that finish

- [x] **Step 1: Read the windows-arm64 run in progress** (`51274193390`). List every layer that
  differs from the released one, and in what: archive members, timestamps, paths, order.
- [x] **Step 2: Dispatch `cold.yml` for windows-x64,** then for macos-arm64. Rerun the failed jobs of
  macos-arm64 while GitHub reports no runner.
  Done differently: the macOS run of `8258047` got no runners and was cancelled; macOS was compared
  on later commits.
- [x] **Step 3: Record in `docs/SPIKES.md`** what did not reproduce. For each cause, take the fix or
  the accepted difference to the developer. A fix in build code joins Task 4.
- [x] **Cold rebuild of each platform after the second batch,** and record the results in
  `docs/SPIKES.md`.
  Every layer reproduced: windows-x64 27 of 27, windows-arm64 19 of 19 and macOS 20 of 20 (runs
  51933577765, 51927487231 and 51911329095).

### Task 4: One batch for everything that rebuilds all layers

Starts when Tasks 1 to 3 have named their contents. Opus.

- [x] **Step 1: Collect,** each as its own commit:
  - the tool and lock file updates Task 2 found to change identities;
  - `KDE_INSTALL_DATAROOTDIR` moved from `pins/kde.toml` to `src/recipes/kde.ts`, once, for every
    build, with its register row and test;
  - FFmpeg's dead hunk, if Task 1 confirms it and the developer approves the patch change;
  - fixes from Task 3;
  - the deferred review minors in build code that the developer picks (Task 7 step 1, asked first).
  The cold results added patches to ICU, qtshadertools and qtdeclarative.
- [x] **Step 2: Review the whole branch,** then prove it on one platform by dispatching
  `windows-arm64` on the branch.
  Differently: the arm64 trial (run 51427493380) ran at `2ca7cea`. The qsb patch was then tried on
  windows-x64 up to `qt-tools-rest` (run 51525486116, at `25954f9`, then cancelled), and the first
  qtdeclarative patch was first built on `main`.
- [x] **Step 3: Land, and dispatch the three platforms.** Done when all seven variants release
  again.
  All seven variants released from `4dc837f`. A second batch followed (below).
- [x] **Release the second batch** (`538c0c0`, the QML build order) on all three platforms.

### Task 5: Schedules that fit the measured times

**Files:** the `cron` lines and header comments of `.github/workflows/*.yml`

- [x] **Step 1: Measure** from the runs of Task 4: wall time of each platform from nothing, time when
  nothing changed, and how often and at what hours macOS jobs were refused a runner.
- [x] **Step 2: Retime** so that at most about 10 runners are busy, cold runs do not overlap a
  platform's own run, and macOS starts at its best hours. Propose to the developer whether a macOS
  run may rerun itself when GitHub had no runner: today that needs a person.
  Done differently: only macOS's starts changed: the developer chose four a day instead of a run
  that reruns itself.
- [x] **Step 3: Confirm the stall check passes** on its next scheduled run. If it does not, fix the
  cause.

### Task 6: Let Renovate run, and rehearse it

- [x] **Step 1: Ask how Renovate merges.** `squash` through GitHub makes a commit that GitHub signs,
  not the developer, and this project otherwise never squashes. Take the choices that `main`'s rules
  allow to the developer, and set `automergeStrategy` to the answer.
  The developer kept `squash`, and `main` has no rules.
- [x] **Step 2: Rehearse.** Move back by one version one pin of each kind Renovate reads: one
  single-source pin, one with an asset per platform, one by commit, one from each custom data
  source that has an older release, one tool, one action. Choose pins that few layers depend on.
  Watch Renovate bring each back, with its checksum filled and its checks passing.
  Done differently: two rollbacks only (a font and a runner label), since past pull requests or
  local runs proved the other kinds. It found faults in Renovate's lookups and `pin-sums` (#58). The
  pull requests were merged by hand.
- [x] **Step 3: Ask the developer to set `PLATFORM_AUTOMERGE` to `enabled`,** then watch one update
  merge without help and the next scheduled run release it.
  Differently: the developer approved that the variable is set for them once the first cold builds
  of every platform are finished and what they found is dealt with. It has been `enabled` since the
  second batch was released, before the cold builds of that batch ended. Renovate merged #55, #28
  and #23 by itself; the queue then stood still, because nothing starts Renovate when checks end,
  and the rest merged after starts by hand. Renovate now runs every three hours (#67).
  Renovate merged dav1d 1.6.0 (#65), and scheduled runs built and released it on windows-x64
  release v2 and v3 and windows-arm64 release (runs 52063758214 and 52064415418). Both Windows debug
  variants needed a rerun: Microsoft's Build Tools installer ended with exit code 1 ("Unable to cache
  catalog using channel uri https://aka.ms/vs/18/stable/channel"), which the workflow did not retry
  then and does since #78.
  macOS was released by a run started by hand (52115433124), at its second attempt for want of a
  runner. All seven variants passed the 9 smoke checks.
  Rust is held back: Renovate merged Rust 1.101.0 (#57), whose LLVM 23.1.8 is newer than the
  platform's 23.1.5, and the macOS smoke jobs failed. #69 went back to 1.100.1 and compares the two
  on every pull request; the developer decided to wait. The Rust update (#71) is open and red by
  design, and #68 and #70 merged past it without anyone.
- [x] **Step 4:** Test again each `docs/REGISTER.md` row that a moved pin touches.
  The rehearsal's two pins needed no test. Of the pins that moved since, the dav1d update (#65)
  touches the rows on FFmpeg's static link, on libavif's CMake package and on the object time stamps
  of windows-arm64. The `media` builds and the smoke checks `images` and `media` passed on all three
  platforms, and a cold rebuild of windows-arm64 reproduced all 19 layers with only the `media`
  objects' time stamps set aside (run 52168656289).

### Task 7: Close the books

- [x] **Step 1: Triage the deferred minors** in the ledger, before Task 4 starts. Drop those that
  Linux took with it or that are already fixed. Take the rest to the developer in groups: fix in
  Task 4, file as an issue, or drop.
  The developer chose to fix all of them. Two wait for the next rebuild of every layer: the comment
  in `src/llvm-signatures.ts` that says LLVM's release files are several gigabytes together, when
  they are about 1.4 GB; and the shell wrapper `bin/qmake` (`src/layers/qt-qmake.ts`), which fails
  when it is run by a relative path without `./` while `CDPATH` is exported, since `cd` then may
  take another directory and prints its name.
- [x] **Step 2: List what can go,** and delete only on the developer's word: merged branches on
  GitHub, the superseded `fix/windows-kde-data` and `try/windows-kde-data`, the merged worktrees
  beside this one, and the runs of the temporary spike workflows.
  Done after the release, on the developer's approval: 17 worktrees, 61 local and 51 remote
  branches, and 69 runs of nine workflows that no longer exist.
- [x] **Step 3: Tick off Tasks 37 and 38** in the earlier plan by pointing to this one, and tell the
  developer that zganda's adoption stage can be specified.
  The developer was told that it can be, once zganda's stage in progress closes.

## Order

Tasks 1, 2, 3 and step 1 of Task 7 run side by side. Task 4 waits for them. Tasks 5 and 6 follow
Task 4. The rest of Task 7 is last.

## Still open

- **Rust 1.101.0** (#71) waits for an LLVM release with macOS archives that is new enough for it.
- **Four small corrections** wait for the next rebuild of every layer. Two are in Task 7 step 1.
  The others came from zganda's first use of the platform:
  - `toolchain/toolchain.json` gives the variant and the flags of the platform's baseline release
    in every prefix, debug ones too, since the layer is shared (`src/layers/toolchain.ts`).
    `docs/CONSUMING.md` says so; the record should not name a variant the prefix does not hold.
  - The check that refuses paths of the build machine (`needlesOf` in `src/build-finish.ts`) does
    not look for the macOS SDK's path, so it let KGuiAddons' package name one.
