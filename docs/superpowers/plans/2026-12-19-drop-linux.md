# Drop Linux Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** zganda-platform builds, checks, publishes and smoke-tests macOS arm64, Windows x64 and
Windows arm64 only, with everything that existed only for Linux deleted.

**Architecture:** Three tasks, each leaving `just ci` green. First the Linux-only components go
while the Linux platforms still exist; then the platforms, variants, workflows and Linux code
paths go, driven by the type checker; then the evergreen documents are rewritten.

**Tech Stack:** Bun and TypeScript (the build driver), TOML pins, GitHub Actions YAML, CMake
recipes, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-19-drop-linux-design.md`

## Global Constraints

- macOS and Windows behave exactly as before: same layers, same components, same options, same
  flags, same checks. The only allowed difference in a macOS or Windows build plan is that every
  layer key changes once, because keys hash all build code.
- Linux stays as a CI host: Ubuntu runners keep the checks, planning, publishing, Renovate and the
  shared data layers. If the data layers build in `linux_container`, that image and the apt
  packages they install stay.
- No rule relaxed (CLAUDE.md rule 2): no new `allow`, ignore entry or tolerance. Deleting a
  tolerance that only Linux used is required.
- Comments stand alone: no plan, stage, spec or date in code comments.
- `REUSE.toml`, `LICENSES/` and `deny.toml` stay complete and exact: a licence text no remaining
  path or component uses is deleted.
- Finished specs, plans, `docs/SPIKES.md` and `docs/spikes/` are not edited.
- Signed kernel-style commits ending with the two trailer lines CLAUDE.md names.

## Review Focus

1. A component pinned for Linux and other platforms loses a macOS or Windows option, hunk or
   patch along with its Linux ones: Task 1 and Task 2 compare the resolved build plan of every
   remaining variant before and after.
2. A ternary or `switch` on the OS collapses to the Linux arm by mistake: the same plan
   comparison catches it for build inputs; review reads every collapsed branch.
3. Renovate keeps a rule, custom manager or package for something deleted: Task 2 runs
   Renovate's config validator and greps `renovate.json` for each deleted name.
4. A reusable workflow keeps a Linux arm that no caller reaches, or loses the Ubuntu host the
   orchestration jobs need: `just workflows` and `test/workflows.test.ts` pass, and Task 2 reads
   each `runs-on` and `container` left.
5. A licence text, REUSE entry or `deny.toml` licence remains that only a deleted component
   needed, or one still needed is deleted: `just ci`'s reuse step, and Task 1 lists each licence
   removed with the component that needed it.

---

### Task 1: Delete the Linux-only components

**Files:**
- Modify: `pins/base.toml`, `pins/qt.toml`, `pins/kde.toml` (delete the 29 components below)
- Delete: `patches/<component>/` for each deleted component
- Modify: recipes and layer code that name a deleted component only (`src/layers/base-openssl.ts`,
  `src/recipes/kde.ts` and others the type checker or tests point to)
- Modify: `docs/DEPENDENCIES.md` (their rows), `docs/REGISTER.md` (rows about them),
  `src/checks/*-exceptions.ts` (entries that name them), `REUSE.toml`, `LICENSES/`
- Test: existing tests that name these components (`test/kde-pins.test.ts`,
  `test/apt-install.test.ts`, `test/base-openssl.test.ts` and others)

**Interfaces:**
- Produces: pins with no component whose `platforms` lists only `linux-x64` and `linux-arm64`.

The components: in base, expat, fontconfig, libxkbcommon, wayland-protocols, libdbus, openssl,
libcups, dotconf, libsndfile, speech-dispatcher, hunspell, libogg, libvorbis, libltdl,
libcanberra; in qt, qtwayland; in kde, plasma-wayland-protocols, kcodecs, kitemviews,
kdbusaddons, kglobalaccel, kservice, solid, kcompletion, kbookmarks, kjobwidgets, kio,
plasma-integration, fcitx5-qt.

- [ ] **Step 1: Record the plans of the remaining variants.** On origin/main, for each macOS and
  Windows variant, write the resolved build plan (components, versions, options, patches and
  flags per layer, without layer keys) to a file under `$TMPDIR`, using the planner's own output
  (`bun src/plan.ts` with the options that print a variant's full plan; read `src/plan.ts` for
  them).
- [ ] **Step 2: Delete the components,** their patch directories, their recipe special cases,
  and their rows and exception entries. A test that only asserted something about a deleted
  component is deleted; a test that asserted a set including one is updated.
- [ ] **Step 3: Run `fish -c 'just ci'`** after committing. Expected: exit 0. Linux variants may
  now lack what they built before; that is expected, since Task 2 removes them.
- [ ] **Step 4: Compare the remaining variants' plans** with Step 1, using the same command on
  the branch. Expected: identical except layer keys. Put the comparison command and its result
  in the report.
- [ ] **Step 5: Commit** (one or more commits, `pins:` / `patches:` subjects).

### Task 2: Remove the Linux platforms, variants, workflows and code paths

**Files:**
- Modify: `src/platform.ts` (remove `linux-x64` and `linux-arm64` from `PlatformId` and
  `PLATFORMS`, their eight variants from `VARIANTS`, `"linux"` from `Os`, and `"asan"` from
  `Kind` with the code that serves only it)
- Modify: every file the type checker then reports, deleting the Linux branch (about 45 files in
  `src/`, among them `flags.ts`, `clang-flags.ts`, `environment.ts`, `layer-environment.ts`,
  `layers/toolchain.ts`, `layers/qtpdf.ts`, `recipes/llvm-release.ts`, `recipes/autotools.ts`,
  `recipes/kde.ts`, `smoke/*.ts`, `checks/*.ts`, `apt-install.ts`, `apt-snapshot.ts`)
- Delete: `src/smoke/desktop*.ts`, ELF-only check code, `smoke/expect/needs-linux-*.txt`,
  the dictionaries layer if only Linux holds
  it (`src/layers.ts` line with `dictionaries`, `src/recipes/data.ts`, its pins and data)
- Delete: `.github/workflows/linux-arm64.yml`, `.github/workflows/linux-x64.yml`
- Modify: `.github/workflows/*.yml` (Linux arms of reusable workflows: the Linux probe jobs,
  matrix containers for variants, apt steps that only variant jobs use), `.github/actions/`
  (container action, if no remaining job uses it), `renovate.json`, `pins/environment.toml`,
  `justfile`, `mise.toml` (tools only Linux used)
- Test: `test/workflows.test.ts` and every test the type checker or a run reports

**Interfaces:**
- Consumes: Task 1's pins.
- Produces: `PlatformId = "macos-arm64" | "windows-x64" | "windows-arm64"`,
  `Os = "macos" | "windows"`, `Kind = "release" | "debug"`, and `VARIANTS` holding exactly
  `macos-arm64-release-apple-m1`, `macos-arm64-debug`, `windows-x64-release-x86-64-v2`,
  `windows-x64-release-x86-64-v3`, `windows-x64-debug`, `windows-arm64-release-armv8.2-a`,
  `windows-arm64-debug`.

- [ ] **Step 1: Write the failing test** in `test/platform.test.ts` (or the file that already
  tests `VARIANTS`): `expect(VARIANTS.map((v) => v.id)).toEqual([...])` with the seven ids
  above, and `expect(Object.keys(PLATFORMS)).toEqual(["macos-arm64", "windows-x64",
  "windows-arm64"])`.
- [ ] **Step 2: Run it.** `mise exec -- bun test test/platform.test.ts`. Expected: FAIL, the
  Linux ids are present.
- [ ] **Step 3: Remove the platforms** in `src/platform.ts`, then run `mise exec -- just types`
  (or the gate's type-check recipe) and delete each Linux branch it reports. Where a branch
  chose between Linux and one other OS, keep the other OS's arm exactly.
- [ ] **Step 4: Keep `cmake/find-installed.cmake`.** The smoke probe includes it on Linux only
  today, but macOS and Windows may need it too (four KF6 QML plugins are not found there without
  it); leave the file, and leave its Linux-only inclusion for a separate fix.
- [ ] **Step 5: Decide the data layers' host.** Read `src/plan.ts --data` and `shared.yml`: if
  the data layers run in `linux_container`, keep the container pin, its action and the apt
  packages their jobs list, and delete the rest; otherwise delete all of them.
- [ ] **Step 6: Remove the Linux workflows and arms,** then run `fish -c 'just workflows'`.
  Expected: exit 0. Grep `renovate.json` for every deleted component, apt package and the
  container; none remains unless Step 5 kept it. Run
  `mise exec -- bunx --bun renovate-config-validator renovate.json` if the repository already
  uses it, otherwise the check `just ci` runs on `renovate.json`.
- [ ] **Step 7: Run `fish -c 'just ci'`** after committing. Expected: exit 0, and
  `grep -rniE 'linux|wayland|\belf\b|apt|asan' src test .github cmake smoke` shows only the CI
  host uses Step 5 kept, Rust target triples or tool names that are not about the Linux target,
  each listed in the report.
- [ ] **Step 8: Compare the remaining variants' plans** with Task 1's Step 1 files. Expected:
  identical except layer keys.
- [ ] **Step 9: Commit** (several commits by area are fine: `platform:`, `ci:`, `smoke:`,
  `checks:`).

### Task 3: Rewrite the evergreen documents

**Files:**
- Modify: `docs/ARCHITECTURE.md`, `docs/CONSUMING.md`, `docs/DEPENDENCIES.md`,
  `docs/REGISTER.md`, `docs/ANALYZER-CONFIG.md`, `docs/OCI.md`, `docs/SBOM.md`, `README.md`,
  `CLAUDE.md` (and `AGENTS.md` if it is the file `CLAUDE.md` links to)

**Interfaces:**
- Consumes: the code after Task 2.

- [ ] **Step 1: Rewrite each document in place** to state the design without Linux: delete Linux
  columns, rows, sections and examples; reword sentences that compared platforms so they read
  as written for two. Keep the Ubuntu CI host where the documents describe CI. No note that
  Linux was removed: the evergreen documents state the current design; the history is in the
  spec.
- [ ] **Step 2: Check** with `grep -rniE 'linux|wayland|flatpak|apt\b|asan' docs/*.md README.md
  CLAUDE.md`: every hit is the CI host or a reference to a frozen record.
- [ ] **Step 3: Run `fish -c 'just ci'`** after committing. Expected: exit 0 (markdown lint and
  link checks included).
- [ ] **Step 4: Commit** (`docs:` subject).

## Landing

After the whole-branch review: one pull request, landed by local fast-forward. Then dispatch
`macos-arm64.yml`, `windows-x64.yml` and `windows-arm64.yml` with `variant=all`; every layer of
every variant must build.
