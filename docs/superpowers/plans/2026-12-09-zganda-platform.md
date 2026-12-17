# zganda-platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new repository, `jmap-world/zganda-platform`, whose GitHub Actions workflows build every
native dependency of zganda from pinned source on five native runners, in fifteen variants, and
publish each nightly set as attested OCI artefacts on GHCR with CycloneDX and SPDX SBOMs.

**Architecture:** A Bun/TypeScript driver reads one pin table (`pins/*.toml`) and builds it in thirteen
layers. Each layer runs as its own job per variant or per platform and has a content-hash identity.
A layer whose identity is already published and attested is reused. Otherwise it is built,
checked, packed deterministically and handed to the next layer. A nightly publishes the whole set
or nothing. A weekly cold run rebuilds everything and must match bit for bit. A small Rust and
CXX-Qt smoke program proves each variant links and works the way zganda will use it.

**Tech Stack:**
- Bun 1.4.5 with TypeScript; tests with `bun test`.
- TOML pin table; CMake, Ninja, Meson and autotools.
- LLVM 23 release binaries on macOS and Linux (QtPdf alone uses the pinned Xcode's AppleClang on
  macOS); on Windows, MSVC from a pinned Visual Studio Build Tools release (Task 16c).
- Qt 6.12.1, Qt WebEngine 6.140.0 for QtPdf, KDE Frameworks 6.32.
- Rust with cxx-qt for the smoke program.
- oras, GitHub artifact attestations, self-hosted Renovate.

**Spec:**
[`../specs/2026-12-09-zganda-platform-design.md`](../specs/2026-12-09-zganda-platform-design.md).
Executors read it alongside this plan; section numbers below (§5.2 and so on) are the spec's.
[`../../SPIKES.md`](../../SPIKES.md) holds the evidence for what the tasks below say the spikes
found.

## Before Task 1: what the developer does

The builder cannot start until the developer has done these, and asks for them if they are missing:

- created the public repository `jmap-world/zganda-platform`;
- created the GHCR package `ghcr.io/jmap-world/zganda-platform`, linked to that repository;
- installed the GitHub App `jmap-world-renovate` on the repository, and created the environment
  `renovate`, which deploys from `main` only, holding the variable `RENOVATE_APP_CLIENT_ID` and
  the secret `RENOVATE_APP_PRIVATE_KEY`.

All three are done.

The builder works in a clone at `~/projects/jmap-world/zganda-platform`, never inside the zganda
repository. The zganda repository does not change at all in this plan (spec §5.10, §6). A library
that will not link statically, which spec §5.3 enters in zganda's `docs/REGISTER.md`, is recorded
instead in this repository's `docs/DEPENDENCIES.md`, under "Shared, and why"; the adoption stage
carries those entries into `REGISTER.md`.

## Global Constraints

- Platforms and runners: `macos-arm64`, `linux-x64`, `linux-arm64`, `windows-x64`,
  `windows-arm64`, each built natively on its own GitHub-hosted runner, with no emulation.
- Fifteen variants exactly, as in spec §5.2's table.
- Compilers:
  - macOS and Linux: LLVM's official release build, at the LLVM major rustc 1.100.1 uses (23).
    On Linux, libc++, libc++abi and libunwind are built from the same release's source with the
    platform's hardening (Task 12).
  - macOS, QtPdf only: the pinned Xcode's AppleClang, without LTO bitcode (Task 17).
  - Windows: MSVC from the Build Tools release `[msvc]` of `pins/environment.toml` pins, which
    Renovate moves; the Windows SDK the runner image provides, unpinned (Task 16c). Each Windows
    job installs the release's toolset beside the runner's Visual Studio, enters it with that
    installation's `vcvarsall.bat <x64|arm64>`, fails unless `VCToolsVersion` and
    `WindowsSDKVersion` are set (vcvarsall reports success without them), and refuses unless
    `cl` is the pinned compiler. The pinned `_MSC_FULL_VER` and the probed SDK are part of every
    Windows layer's identity (Tasks 8, 14, 16c); the toolset, SDK and `_MSC_FULL_VER` found are
    in its record, its SBOM and `toolchain.json` (Task 12).
  - Windows release variants keep `/GL`. zganda's Windows build compares its own
    `_MSC_FULL_VER` with the one `toolchain.json` records and stops, naming both, when they differ
    (`docs/CONSUMING.md`, Task 25); zganda installs the same Build Tools release.
- Build environments:
  - Linux builds run in `ubuntu:24.04` pinned by digest (glibc 2.39).
  - macOS builds set `MACOSX_DEPLOYMENT_TARGET=15.0`, and select the pinned Xcode with
    `sudo xcode-select -s`, then check `xcodebuild -version`.
  - Windows targets Windows 11 only. Windows builds run on `D:`, with `TEMP` and `TMP` there
    too: `windows-2025` has 27–30 GB free on `C:`, and the static `qtdeclarative` build needs
    about 40 GB.
- Windows C runtime, `WINDOWS_CRT` = `/MT` in every variant: CMake's
  `CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`, Rust's `-Ctarget-feature=+crt-static`, and
  `/NODEFAULTLIB:libucrt.lib /DEFAULTLIB:ucrt.lib` at a program's final link, so the program
  links the VC runtime statically and takes the Universal CRT from the system.
- Release, for shipping, performance first: `-O2`, ThinLTO, `NDEBUG`; the C and C++ libraries
  ship as bitcode archives on macOS and Linux. On Windows, `/O2 /GL`. No `-O3`.
- Debug, for daily development: `-Og` with full debug information, frame pointers and
  `QT_FORCE_ASSERTS`. On Windows, `/O1 /Z7` and the release C runtime.
- ASan+UBSan, for fuzzing and sanitizer test runs: Linux only, at the baseline level, without
  `_FORTIFY_SOURCE`.
- Hardening in every variant: spec §5.2's standard set, control-flow protection, and the C++
  library's fast hardening mode. Release keeps only the hardening that costs about 1% or less
  AND that Chrome, Firefox, Apple and the major Linux distributions ship in their release
  builds. Release keeps no hardening beyond that (Task 16b). Flags are chosen from research and
  what those projects ship, never by measuring.
- Static linking unless shown not to work. The exceptions allowed to stay shared are the ones in
  spec §5.3 and those `docs/DEPENDENCIES.md` lists under "Shared, and why". On Linux these are
  the system's GLib (libglib, libgobject, libgio, libgthread, used by qtbase, QtPdf and the
  speech-dispatcher client), libmount and libblkid (KCoreAddons, KIO), libva, libva-drm and
  libdrm (FFmpeg's VAAPI, linked directly), and libpulse (libcanberra's PulseAudio driver), with
  glibc, EGL and GL, and libwayland. Qt Multimedia uses PipeWire, loaded at run time.
- Qt is built without:
  - X11 and xcb;
  - Qt's OpenSSL on macOS and Windows. Linux Qt has OpenSSL loaded at run time, because KIO
    needs Qt's TLS classes;
  - `qml-network`, with the Kirigami patch that makes Kirigami compile without it (Task 18);
  - Quick 3D, WebEngine (apart from QtPdf), Designer plugins, examples and tests.
- Qt features are set as `-DFEATURE_<name>=ON|OFF`, as the spikes set them: Qt reads
  `FEATURE_<name>` where the feature is defined, and treats `QT_FEATURE_<name>` as its own
  result. The one exception is `-DQT_FEATURE_static_runtime` for QtPdf (Task 17).
- Pinning and Renovate:
  - Every version, checksum and digest is written once, in `pins/` (P6). The exceptions are:
    - tool versions, which live in `mise.toml`;
    - the commits of actions and the Renovate image's digest, which live in the workflows;
    - the Linux container's digest, written again in each workflow job that runs in it
      (`build.yml`, `layer.yml`, and `smoke.yml` from Task 20), because zizmor cannot see that an
      image given by an expression is pinned; `test/workflows.test.ts` keeps each equal to
      `linux_container`, and Renovate moves them together in one group (Task 14);
    - the smoke program's crate versions, which live in `smoke/Cargo.lock`.
  - The Windows SDK is not written anywhere: it is read on the runner.
  - Packages installed with apt in the Linux container carry no version. Each Linux job records
    the versions it installed (`dpkg-query`) in its layer record and SBOM, and the versions the
    probe job resolves for a layer's packages, and for every package in their dependency
    closure, are part of that layer's identity, as the MSVC toolset is on Windows (Tasks 8, 14,
    22).
  - Renovate moves every pin, with a three-day minimum release age.
- Workflows:
  - Actions are pinned by commit, and `permissions: {}` is the default.
  - actionlint, zizmor, pinact, REUSE and betterleaks all pass.
  - Every job's `timeout-minutes` is at most 330.
- Branches and publishing:
  - The builder pushes freely to its own work branches.
  - The builder's changes reach `main` only through a pull request the developer approves, one
    per milestone. Renovate's bump pull requests merge themselves once their checks pass, while
    the repository variable `PLATFORM_AUTOMERGE` is `enabled` (Task 25).
  - Nothing is pushed to GHCR before the first such merge.
- Repository conventions (zganda's):
  - Every non-Markdown file starts with the two SPDX lines: `GPL-3.0-only`, plus
    `2026 Aryan Ameri <github@aryan.ameri.coffee>`.
  - Code comments stand alone.
  - No lint or warning is relaxed by an agent.
  - No dependency or tool is adopted without the developer's approval (Task 3).
  - Commits are signed, kernel-style, and end with the `Developed-by:` and `Assisted-by:`
    trailers, with no other AI attribution.
- Subagents run on Sonnet (mechanical work) or Opus (judgement), at medium effort, with the model
  named in every launch.
- Nothing private is logged.
- Questions go to the developer one at a time, with the question tool.

## Review Focus

The five conditions that the spec implies, that no headline test exercises, and that would hurt
most. Each has its test in the task named.

1. **A layer identity that misses an input.** A patch, a recipe helper, a flag, the container
   digest, the Windows toolset read on the runner or a tool version changes, but the identity does
   not. The nightly then reuses a stale layer, which is anti-goal 1. Task 8 adds a test that
   changes each input field in turn and expects a new identity each time.
2. **A partial set made current.** One variant fails after the others have been built. No tag may
   move unless the failed platform is recorded as blocked. Task 24 adds tests for
   `decidePublish`.
3. **Paths of the build machine left inside the prefix.** `.pc`, `.prl`, CMake config files and
   `qt.conf` can name the runner's build directory, and break once the platform is unpacked
   anywhere else. Task 9's relocation check covers this; Task 20 builds the smoke program against
   the platform unpacked at a different path.
4. **A truncated archive on a full disk.** A runner's disk can fill: `windows-2025`'s `C:` filled
   during a spike build (`docs/SPIKES.md`, item 6). Task 9's `packLayer` re-reads what it wrote
   and compares entry counts and hashes with the prefix.
5. **An upstream source that changed under the same URL, or a pin with no checksum.** Task 7
   refuses both; Task 6's `pin-sums` never overwrites a value already set.

---

## Milestone 0: groundwork

No pull request goes to `main` in this milestone. Its files reach `main` with Milestone 1's pull
request.

### Task 1: Scaffold the repository and its gate

**Files:**
- Create: `mise.toml`, `justfile`, `package.json`, `bun.lock`, `tsconfig.json`, `bunfig.toml`,
  `.oxlintrc.json`, `.oxfmtrc.json`, `REUSE.toml`, `LICENSES/GPL-3.0-only.txt`,
  `LICENSES/CC-BY-4.0.txt`, `.gitignore`, `CLAUDE.md` (with `AGENTS.md` as a
  symlink to it), `README.md`
- Create: `.github/workflows/checks.yml`
- Create: `docs/superpowers/specs/2026-12-09-zganda-platform-design.md` and
  `docs/superpowers/plans/2026-12-09-zganda-platform.md`, copied from zganda's `platform-design`
  branch
- Create: `src/lib.ts`, `test/lib.test.ts`

**Interfaces:**
- Produces:
  - `class RefusalError extends Error` (`src/lib.ts`): a refusal the user can act on. Its message
    names the fix.
  - `run(cmd: string[], opts?: { cwd?: string; env?: Record<string, string> }): Promise<string>`:
    runs a command, returns stdout, and throws a `RefusalError` naming the command and its exit
    code.
  - `sha256File(path: string): Promise<string>`: lowercase hex.
  - `just ci` = `reuse workflows secrets scripts fmt-check test`. `workflows` is actionlint,
    zizmor and `pinact run --check`. `scripts` is Oxlint, type-aware, and `tsc --noEmit`. `test` is
    `bun test`.

- [ ] **Step 1: Look up current practice.** Confirm the following and note each source in the
  commit body:
  - the GitHub-hosted runner labels: `macos-26`, `ubuntu-26.04`, `ubuntu-26.04-arm`,
    `windows-2025`, `windows-11-arm`;
  - that `container:` jobs run on both Linux labels;
  - the current versions of the tools `mise.toml` will pin.
- [ ] **Step 2: Write `mise.toml`.**
  - Copy zganda's pins for `bun`, `just`, `uv`, `reuse`, `actionlint`, `zizmor`, `pinact`,
    `betterleaks`, `jq`, `cmake` and `ninja`. Add no other tool: `oras` and the platform's `rust`
    wait for Task 3's approval and are added by Tasks 14 and 20.
  - Set `disable_tools = ["node"]`, as zganda does.
- [ ] **Step 3: Write `CLAUDE.md`.** It holds zganda's rules that apply here:
  - comments stand alone;
  - commit format and trailers;
  - no rule relaxed;
  - adopt only with approval;
  - subagent models;
  - nothing private logged;
  - questions one at a time;
  - pushes to work branches only; the builder's changes reach `main` through approved pull
    requests.
  - It also says where the spec and plan are, and that `just ci` is the gate.
- [ ] **Step 4: Write the failing test.** In `test/lib.test.ts`:
  - `run(["false"])` rejects with a `RefusalError` whose message contains `false` and `exit 1`;
  - `sha256File` of a temporary file containing `abc` equals
    `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`.
- [ ] **Step 5: Run `bun test` and confirm the failure.** Expected: FAIL, because
  `src/lib.ts` does not exist yet.
- [ ] **Step 6: Implement `src/lib.ts`.** Use `Bun.spawn` and `Bun.CryptoHasher`.
- [ ] **Step 7: Write `checks.yml`.**
  - It runs on `pull_request` and on pushes to any branch.
  - One job on `ubuntu-26.04-arm` runs `mise install` and then `just ci`.
  - Actions are pinned by commit, with `permissions: {}` at the top and `contents: read` on the
    job.
- [ ] **Step 8: Run `mise exec -- just ci`.** Expected: every recipe passes, and the worktree is
  clean afterwards.
- [ ] **Step 9: Commit.** Commit `scaffold: add the repository's tools, gate and rules`.
- [ ] **Step 10: Push the work branch `work/scaffold`.** Confirm `checks` is green on GitHub.

### Task 2: Spike the unknowns

Done. `docs/SPIKES.md` records the answers, and supersedes the questions below about pinning
the MSVC toolset and Windows SDK (they are not pinned) and about Node.js and `html5lib` for
QtPdf (not needed).

Throwaway builds on work branches. They answer spec §9 items 1, 2, 3, 4, 6 and 8 before any
recipe is written. Item 7 is answered by Task 24's first cold run. Item 5 is checked live in
zganda's adoption stage (spec §5.10); before that, Task 20's `plugins` check proves that `ibus` and
`wayland` are linked.

**Files:**
- Create: `spikes/*.sh` and `.github/workflows/spike.yml`, both deleted at the end of the task.
- Create: `docs/SPIKES.md`, which is kept.

**Interfaces:**
- Produces: `docs/SPIKES.md`, with one section per item. Each section gives:
  - the question;
  - the runner or runners it was tried on;
  - the commands;
  - the result;
  - what the plan's later tasks must do because of it.

- [ ] **Step 1: Write `spike.yml`.** A `workflow_dispatch` workflow with a `spike` input. Its
  matrix covers the five runners; the Linux runners use `ubuntu:24.04`. It runs
  `spikes/<spike>.sh` and uploads the logs. A job's `timeout-minutes` is 330.
- [ ] **Step 2: Item 4, libc++.** Download LLVM 23.1.5's Linux X64 and ARM64 release archives.
  Record:
  - whether the archives contain `libc++.a`, `libc++abi.a` and `libunwind.a`, built with PIC;
  - the clang resource directory's sanitizer runtimes;
  - the archive's signature or attestation format;
  - the unpacked size.
- [ ] **Step 3: Item 1, static KDE plugins.**
  - Build a minimal static Qt: qtbase, qtdeclarative, qtshadertools, qtsvg and qtwayland.
  - Build Kirigami, Kirigami Addons, qqc2-desktop-style and Breeze as static QML plugins.
  - On Linux, build plasma-integration as a static platform theme.
  - Link them into a cxx-qt hello-world that opens a Kirigami window offscreen.
  - Do this on `macos-26`, `ubuntu-26.04` and `windows-2025`.
  - Record:
    - every patch needed, and the vcpkg port patch it was taken from, if any;
    - how `Q_IMPORT_QML_PLUGIN` and `Q_IMPORT_PLUGIN` are reached from cxx-qt's
      `link_qt_object_files`.
- [ ] **Step 4: Item 2, QtPdf.** Build QtPdf from the 6.12.1 `qtwebengine` tarball, statically,
  with `QT_FEATURE_qtwebengine_build=OFF`, on all five runners. Record per runner:
  - success or the first error;
  - the time and the peak disk use;
  - the Node.js and `html5lib` versions used.
- [ ] **Step 5: Item 3, static FFmpeg.** Build FFmpeg statically, decode-only, and Qt Multimedia
  with `-DQT_DEPLOY_FFMPEG=OFF` against it, on `ubuntu-26.04` and `windows-11-arm`. Record:
  - what `libQt6FFmpegMediaPluginImpl.prl` and the CMake targets record about FFmpeg's paths;
  - what rewrite makes them relocatable.
- [ ] **Step 6: Item 6, time and disk.** From the runs above, record each heavy build's wall time
  and peak disk use on `macos-26` and on each other runner. Then propose where the Qt layer must
  be split to stay under 330 minutes on the slowest runner (for example, `qt-base` and
  `qt-rest`). Record whether Linux x64 runners' `/mnt` gives extra disk.
- [ ] **Step 7: Toolchain installation.** On each Windows runner, find:
  - how to install one exact MSVC toolset and Windows SDK (`vs_installer.exe modify` with
    component IDs);
  - how to select them (`vcvarsall.bat -vcvars_ver=`).

  On `macos-26`, list the installed Xcode versions and confirm that `xcode-select -s` selects one.
  Record the commands.

  Also, on `windows-11-arm`, link the spike's cxx-qt program against the static Qt built with
  Qt 6.12's hybrid C runtime option. Record which `/M` flag the C and C++ code must use, and
  whether Rust must build with `+crt-static`, so that Rust's C runtime and Qt's agree. Record the
  answer as `WINDOWS_CRT`, the flag Tasks 5 and 10 use.
- [ ] **Step 8: Item 8, the fuzz nightly's ASan runtime.** On `ubuntu-26.04`:
  - build a small C++ static archive with LLVM 23.1.5's clang and `-fsanitize=address`;
  - build a cargo-fuzz target with the nightly toolchain that zganda's fuzzers pin, linked against
    that archive;
  - run the target for a few seconds, with one input that makes the C++ code read out of bounds.

  Record whether it links, whether it runs, and whether ASan reports the read in the C++ code.
  If any of the three fails, the ASan variants must follow the nightly's LLVM (spec §9, item 8):
  bring it to the developer under Step 10.
- [ ] **Step 9: Write `docs/SPIKES.md` from the results.** Delete `spikes/` and `spike.yml`.
  Commit `docs: record what the spikes found`.
- [ ] **Step 10: Stop if a spike changes the design.** This applies to:
  - a library that will not link statically (spec §5.3);
  - the fuzz nightly's ASan runtime refusing the platform's instrumented C++ (Step 8);
  - QtPdf failing on Windows arm64 (spec §5.6, the blocked-platform rule);
  - a layer that cannot be cut under 330 minutes.

  Bring each such finding to the developer as its own question before going on.

### Task 3: The dependency register, for approval

**Files:**
- Create: `docs/DEPENDENCIES.md`

**Interfaces:**
- Produces: the approved list from which Tasks 6, 12–19 and 21 write pin entries. A component
  that is not on it is not built.

- [ ] **Step 1: Work out the full list.** Start from each Qt and KDE module's configure summary,
  run in Task 2. Cover:
  - every library underneath them, starting from spec §5.4's list;
  - every build tool: Python (3.8 or later for QtPdf), Perl if needed, nasm, Meson, gperf, bison
    and flex (for the KIO chain), gettext's `msgfmt` and `msgmerge` (on every platform: KDE's
    i18n macros require them), `zstd` (LLVM's archives), `gpgv` or another OpenPGP verifier
    (LLVM's signatures), MSYS2 and gas-preprocessor (FFmpeg with MSVC, and its arm64 assembly),
    oras, and `gh` (for `gh attestation verify`). QtPdf needs no Node.js and no `html5lib`;
  - the packages installed with apt in the Linux container for building: the development files
    of the shared system libraries (libpulse or pipewire, libva and libdrm, EGL and GL,
    libwayland-client), OpenSSL's headers for Qt's run-time OpenSSL, and what the KIO chain asks
    for (libmount);
  - every test tool: weston, sway, python-dbusmock;
  - the SBOM schema validators;
  - the Rust crates of the smoke program: `cxx`, `cxx-qt`, `cxx-qt-lib`, `cxx-qt-build`;
  - the candidates added by the desktop integration in spec §5.5: fcitx5-qt as a static input
    context, and breeze-icons built as a resource library;
  - the four patches from vcpkg (MIT) that the KDE layer carries (Task 18);
  - the choices `docs/SPIKES.md` leaves open: whether FFmpeg has VAAPI, which makes libva,
    libva-drm and libdrm direct dependencies of the binary (spec §5.3); whether qtbase turns glib
    off (`-DFEATURE_glib=OFF`), which it otherwise finds by itself; and how gettext's libintl and
    tools are built on Windows (the spike took vcpkg's `gettext[tools]`, 20 minutes a build).
- [ ] **Step 2: Write `docs/DEPENDENCIES.md`.** Follow the manner of zganda's
  `docs/DEPENDENCIES.md`. Each entry gives:
  - name and version;
  - upstream URL;
  - licence (SPDX);
  - the layer it belongs to;
  - why it is needed, naming the Qt or KDE feature that asks for it;
  - platforms;
  - the alternatives, where there is a choice.

  Tools and test tools are listed apart from shipped components. Each tool names where it will be
  pinned: in `mise.toml` when mise provides it on all five platforms (`oras`, `rust`, `gh`),
  otherwise as a `[[tool]]` entry in `pins/environment.toml` (Task 6). Packages installed with
  apt in the Linux container, for building or for tests, become `[[apt]]` entries there, with
  exact versions and the jobs that install them.

  A section "Shared, and why" records each library that will not link statically (spec §5.3),
  with the evidence from Task 2. Task 2 found none, so it starts empty.
- [ ] **Step 3: Commit.** Commit `docs: list every component and tool the platform needs`.
- [ ] **Step 4: Ask for approval.** Ask the developer, with the question tool, to approve the
  list. Present only the entries that involve a choice as questions, one at a time. Record the
  answers in the file and commit them. **No layer is built before this approval.**

---

## Milestone 1: toolchain and base libraries on all five platforms (pull request 1)

The tasks run in this order: 4 to 11, then 14, then 12, 13 and 15 onwards. Task 14 runs right
after Task 11, because Tasks 12 and 13 build on the runners through its workflow. The numbers are
kept so that references to them stay stable.

### Task 4: Platforms and variants

**Files:**
- Create: `src/platform.ts`, `test/platform.test.ts`

**Interfaces:**
- Produces:

```ts
export type PlatformId = "macos-arm64" | "linux-x64" | "linux-arm64" | "windows-x64" | "windows-arm64";
export type Os = "macos" | "linux" | "windows";
export type Kind = "release" | "debug" | "asan";
export type Level = "x86-64-v2" | "x86-64-v3" | "armv8-a" | "armv8.2-a" | "apple-m1";
export interface Platform { id: PlatformId; os: Os; arch: "x64" | "arm64"; runner: string; baseline: Level }
export interface Variant { id: string; platform: PlatformId; kind: Kind; level: Level }
export const PLATFORMS: Readonly<Record<PlatformId, Platform>>;
export const VARIANTS: readonly Variant[];
export function variantById(id: string): Variant;          // RefusalError naming the valid ids
export function variantsOf(platform: PlatformId): Variant[];
```

  Variant ids:
  - `<platform>-release-<level>` for release variants, for example
    `linux-x64-release-x86-64-v3`;
  - `<platform>-debug` and `<platform>-asan` otherwise.

- [ ] **Step 1: Write the failing test.**
  - `VARIANTS.length === 15`.
  - The sorted ids equal exactly:

    ```text
    linux-arm64-asan
    linux-arm64-debug
    linux-arm64-release-armv8-a
    linux-arm64-release-armv8.2-a
    linux-x64-asan
    linux-x64-debug
    linux-x64-release-x86-64-v2
    linux-x64-release-x86-64-v3
    macos-arm64-debug
    macos-arm64-release-apple-m1
    windows-arm64-debug
    windows-arm64-release-armv8.2-a
    windows-x64-debug
    windows-x64-release-x86-64-v2
    windows-x64-release-x86-64-v3
    ```

  - Debug and ASan variants have their platform's `baseline` level. The baselines are:
    - `x86-64-v2` on both x64 platforms;
    - `armv8-a` on `linux-arm64`;
    - `armv8.2-a` on `windows-arm64`;
    - `apple-m1` on macOS.
  - `variantById("linux-x64-release-x86-64-v4")` throws a `RefusalError`.
- [ ] **Step 2: Run `bun test test/platform.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement `src/platform.ts`.** Use the runner labels confirmed in Task 1.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `driver: name the platforms and the fifteen variants`.

### Task 5: Compiler and linker flags

**Files:**
- Create: `src/flags.ts`, `test/flags.test.ts`

**Interfaces:**
- Consumes: `Variant`, `PLATFORMS` (Task 4).
- Produces:

```ts
export interface Toolchain { root: string; cc: string; cxx: string; ar: string; ranlib: string; nm: string; readobj: string }
export interface Flags {
  env: Record<string, string>; cflags: string[]; cxxflags: string[]; ldflags: string[]; rustflags: string[];
}
export function flagsFor(v: Variant, tc: Toolchain, ctx: { buildRoot: string; epoch: number }): Flags;
```

- [ ] **Step 1: Write the failing tests.** One per row below. Each asserts that the flags
  *contain* the values listed, and that they do *not* contain the ones marked "not".

  | Variant | Must contain | Must not contain |
  | --- | --- | --- |
  | `linux-x64-release-x86-64-v3` | `-march=x86-64-v3`, `-O2`, `-flto=thin`, `-D_FORTIFY_SOURCE=3`, `-fstack-protector-strong`, `-fstack-clash-protection`, `-fcf-protection=full`, `-fPIE` (cflags); `-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST`, `-stdlib=libc++` (cxxflags); `-fuse-ld=lld`, `-pie`, `-Wl,-z,relro`, `-Wl,-z,now`, `-Wl,-z,noexecstack`, `-flto=thin`, `-stdlib=libc++`, `-static-libstdc++`, `-rtlib=compiler-rt`, `-unwindlib=libunwind`, `-Wl,-Bstatic`, `-lc++abi`, `-lunwind`, `-Wl,-Bdynamic` (ldflags); `-Ctarget-cpu=x86-64-v3`, `-Clinker-plugin-lto`, `-Clink-arg=-fuse-ld=lld`, `-Clink-arg=-stdlib=libc++`, `-Clink-arg=-l:libc++.a`, `-Clink-arg=-l:libc++abi.a`, `-Clink-arg=-lpthread` (rustflags); `-ffile-prefix-map=<buildRoot>=.` (cflags); env `SOURCE_DATE_EPOCH` = the epoch, env `CXXSTDLIB` set empty | `-O3`, `-g` |
  | `linux-arm64-release-armv8-a` | `-march=armv8-a`, `-mbranch-protection=standard`; `-stdlib=libc++`, `-static-libstdc++`, `-unwindlib=libunwind` (ldflags); `-Clink-arg=-l:libc++.a` (rustflags) | `-fcf-protection=full` |
  | `linux-arm64-debug` | `-Og`, `-g`, `-DQT_FORCE_ASSERTS`, `-march=armv8-a` | `-flto=thin`, `-Clinker-plugin-lto` |
  | `linux-x64-asan` | `-fsanitize=address,undefined`, `-fno-omit-frame-pointer`, `-O1`, `-g` (cflags and ldflags) | `-D_FORTIFY_SOURCE=3` |
  | `macos-arm64-release-apple-m1` | `-mcpu=apple-m1`, `-mmacosx-version-min=15.0`, `-flto=thin`, `-D_FORTIFY_SOURCE=3`, `-fstack-protector-strong`, `-fstack-clash-protection`, `-mbranch-protection=standard` (cflags); `-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST` (cxxflags); `-Wl,-lto_library,<root>/lib/libLTO.dylib` (ldflags); `-Ctarget-cpu=apple-m1`, `-Clinker-plugin-lto` (rustflags); env `MACOSX_DEPLOYMENT_TARGET=15.0`, `ZERO_AR_DATE=1` | `-fuse-ld=lld`, `-stdlib=libc++` |
  | `windows-x64-release-x86-64-v3` | `/arch:AVX2`, `/O2`, `/GL`, `/GS`, `/guard:cf`, `/Brepro`, `/MT`, `/D_MSVC_STL_HARDENING=1`, `/pathmap:<buildRoot>=.` (cflags); `/LTCG`, `/DYNAMICBASE`, `/HIGHENTROPYVA`, `/CETCOMPAT`, `/guard:cf`, `/Brepro`, `/PDBALTPATH:%_PDB%`, `/NODEFAULTLIB:libucrt.lib`, `/DEFAULTLIB:ucrt.lib` (ldflags); `-Ctarget-cpu=x86-64-v3`, `-Ctarget-feature=+crt-static`, `-Clink-arg=/NODEFAULTLIB:libucrt.lib`, `-Clink-arg=/DEFAULTLIB:ucrt.lib` (rustflags) | `-O2`, `-Clinker-plugin-lto`, `/MD` |
  | `windows-arm64-release-armv8.2-a` | `/arch:armv8.2`, `/guard:cf`, `/O2`, `/GL`, `/MT`; `-Ctarget-feature=+crt-static` (rustflags) | `/CETCOMPAT` |
  | `windows-x64-debug` | `/O1`, `/Z7`, `/DQT_FORCE_ASSERTS`, `/MT` (`WINDOWS_CRT`) | `/GL`, `/MD`, `/MDd`, `/MTd` |

  Two rows need checking against current documentation before they are relied on (rule 8):
  - `windows-x64-release-x86-64-v2`: what x86-64-v2 maps to in MSVC (no `/arch:AVX` and no
    `/arch:AVX2`; MSVC's default SSE2 plus `/d2archSSE42` is not public). Record the decision in
    the test's name.
  - `/D_MSVC_STL_HARDENING=1`: confirm the switch name against Microsoft Learn.

  Two flags need the same check: `-fstack-clash-protection` and `-mbranch-protection=standard`
  for Mach-O arm64 under LLVM 23. If one is refused or has no effect there, drop it from the
  macOS row and say so in the test's name.

  The Linux link flags are the ones the spikes linked with (`docs/SPIKES.md`, items 1, 2 and 4):
  `-static-libstdc++` does not bring `libc++abi` and `libunwind` statically, hence the
  `-Wl,-Bstatic` group; rustc passes `-nodefaultlibs`, so the Rust link names the libc++
  archives itself, and `CXXSTDLIB` is empty so the `cc` crate adds no `-lstdc++`.

  `<root>` is `Toolchain.root`, the toolchain layer's directory (Task 12).

- [ ] **Step 2: Run `bun test test/flags.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement `flagsFor`.** One table per OS, then additions per kind, then per
  level. Every Windows variant uses the release C runtime, `WINDOWS_CRT` = `/MT`, as spec §3
  requires, with `+crt-static` and the two `ucrt` link arguments for Rust. `rustflags` holds
  `-Ctarget-cpu=` for the level, plus `-Clinker-plugin-lto` in release variants on macOS and
  Linux, so that the C inside Rust crates and the platform's C agree (spec §5.4), plus the link
  arguments above.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `driver: derive each variant's compiler and linker flags`.

### Task 6: The pin table, its loader and its checksums

**Files:**
- Create: `pins/environment.toml`, `pins/toolchain.toml`, `pins/base.toml`
- Create: `src/pins.ts`, `src/pin-sums.ts`
- Create: `test/pins.test.ts`, `test/pin-sums.test.ts`, `test/fixtures/pins/*.toml`
- Create: `renovate.json`

**Interfaces:**
- Consumes: `Variant`, `PlatformId`, `Os`, `Kind` (Task 4); `LayerName` (declared here, and
  used by Task 8).
- Produces:

```ts
export type LayerName =
  "toolchain" | "base" | "icu" | "media" | "qt-tools-base" | "qt-tools-rest" | "qt-base"
  | "qt-declarative" | "qt-rest" | "qtpdf" | "kde" | "fonts" | "dictionaries";
export type BuildSystem = "llvm-release" | "msvc" | "cmake" | "meson" | "autotools" | "configure" | "qt" | "data";
export interface Patch { file: string; sha256: string }
export interface Asset { url: string; sha256: string }
// Exactly one of `url` with `sha256`, or `assets`, is set.
export interface Source { url?: string; sha256?: string; assets?: Partial<Record<PlatformId | "source", Asset>> }
export interface Component extends Source {
  name: string; layers: LayerName[]; version: string;
  producer: string; license: string; purl: string; cpe?: string;
  build: BuildSystem; options: string[];
  optionsBy: Partial<Record<Os | Kind | PlatformId, string[]>>;
  platforms?: PlatformId[]; patches: Patch[]; omitted?: string[];
}
export interface Tool extends Source { name: string; version: string; jobs: LayerName[] }
export interface AptPackage { name: string; jobs: (LayerName | "smoke")[] }  // no version: see `[[apt]]`
export interface Schema { name: string; url: string; sha256: string }
export interface Environment {
  linuxContainer: string; xcode: string;
  sourceDateEpoch: number; tools: Tool[]; apt: AptPackage[]; schemas: Schema[];
}
export function readPins(dir: string, mode: { forBuild: boolean }): Promise<Component[]>;
export function readEnvironment(dir?: string): Promise<Environment>;
export function componentsOf(layer: LayerName, platform: PlatformId, all: Component[]): Component[];
export function optionsFor(c: Component, v: Variant): string[];
export function sourceOf(s: Source & { name: string; version: string }, key: PlatformId | "source"): Asset;
  // `{version}` and `{minor}` substituted; for a single `url`, the key is ignored;
  // RefusalError when no asset has the key
```

  The `pin-sums` CLI is `bun src/pin-sums.ts [dir]`. It fills every empty `sha256 = ""` by
  downloading the source: a component's, each of its `assets`, each `[[tool]]`'s and each
  `[[schema]]`'s. It never changes a value already set.

  In TOML, each `[[component]]` uses these keys:
  - `name`, `layer` (one layer's name, or a list for a component built in more than one, as
    qtbase is in `qt-tools-base` and `qt-base`), `version` (under a `# renovate:` comment), `url` (with `{version}`, and
    optionally `{minor}`, the version's first two parts: Qt's, Qt WebEngine's and KDE's download
    paths name both), `sha256`;
  - `producer`, `license`, `purl`;
  - optionally `cpe`;
  - `build`, `options`;
  - optionally: `options_<os|kind|platform>` (read into `optionsBy`), `platforms`,
    `patches = [{ file, sha256 }]`, and `omitted` (the features left out, which become VEX
    statements in Task 22).
  - instead of `url` and `sha256`, `assets = { <platform or "source"> = { url, sha256 } }`, for a
    component released as one file per platform. Its version is still written once.

  `pins/environment.toml` also holds three tables, so that every version outside `mise.toml` has
  one place:
  - `[[tool]]`: a build tool that mise does not provide on every platform, with `name`, `version`
    (under a `# renovate:` comment), `url` and `sha256` or `assets`, and `jobs`, the layers whose
    jobs install it;
  - `[[apt]]`: a package installed with apt in the Linux container, for building or for tests,
    with `name` and `jobs`, the layers (or `"smoke"`) whose jobs install it, each named: only
    the layers built in the container (`toolchain`, `base`, `icu`, `media`, `qt-tools-base`,
    `qt-tools-rest`, `qt-base`, `qt-declarative`, `qt-rest`, `qtpdf`, `kde`) and `"smoke"`, never `fonts` or `dictionaries`, which run outside it and
    have no apt probe, and never a word such as `all`. It has no version,
    by the developer's decision: apt installs what the pinned image's archive offers. The
    versions actually installed, of the package and of everything apt pulls in with it, are
    read on the runner instead, enter the identity of the Linux layers that use the package
    (Task 8) and are recorded in each layer record and SBOM
    (Tasks 10, 22), as the MSVC toolset is on Windows;
  - `[[schema]]`: a document schema the tests validate against, with `name`, `url` and `sha256`.

- [ ] **Step 1: Write the failing tests** in `test/pins.test.ts`, against fixtures:
  - A valid fixture loads, in file order.
  - Each of these is refused with a `RefusalError` naming the file and the component:
    - an unknown key;
    - a `sha256` that is not 64 lowercase hex characters;
    - an empty `sha256`, with `{ forBuild: true }` only; `{ forBuild: false }` accepts it;
    - a component with both `url` and `assets`, or with neither;
    - a duplicate `name`;
    - a `url` without `{version}`;
    - an unknown `layer`, `build` or platform;
    - a missing `license`, `producer` or `purl`.
  - `optionsFor` returns the common options, then the OS's, then the kind's, then the
    platform's, in that order.
  - `componentsOf("base", "macos-arm64", …)` leaves out a component whose `platforms` is
    `["linux-x64", "linux-arm64"]`.
  - `sourceOf` of a component with `assets` for `linux-x64` and `macos-arm64` returns the
    `linux-x64` asset with `{version}` substituted, and refuses `windows-x64`. A `url` holding
    `{minor}` for version `6.140.0` gets `6.140`.
  - `readEnvironment` of a fixture with one `[[tool]]`, one `[[apt]]` and one `[[schema]]` returns
    them in `tools`, `apt` and `schemas`; an unknown key in any of the three is refused, and so
    is a `version` key in an `[[apt]]` entry, and so is an `[[apt]]` `jobs` value of `fonts`,
    `dictionaries` or `all`.
- [ ] **Step 2: Write the failing tests** in `test/pin-sums.test.ts`. A `Bun.serve` on
  localhost serves a tarball.
  - An empty `sha256` is filled with the tarball's hash, for a component, for each of a
    component's `assets`, for a `[[tool]]` and for a `[[schema]]`.
  - A set `sha256` is left byte for byte.
  - A 404 makes the CLI exit non-zero without changing the file.
  - Comments and Renovate markers survive. The file is edited by line, not re-serialised.
- [ ] **Step 3: Run `bun test test/pins.test.ts test/pin-sums.test.ts`.** Expected: FAIL.
- [ ] **Step 4: Implement `src/pins.ts` and `src/pin-sums.ts`.** Parse with Bun's built-in TOML
  import (`Bun.TOML.parse`).
- [ ] **Step 5: Write the real pin files.**
  - `pins/environment.toml`:
    - the `ubuntu:24.04` digest;
    - the Xcode version (26.6 when the spikes ran; the identity is Xcode's version, since two
      Xcodes can carry one SDK);
    - no Windows SDK: it is read on the runner (Global Constraints);
    - `source_date_epoch`;
    - a `[[tool]]` entry for each build tool Task 3 placed here (pkgconf, NASM for Windows x64,
      zstd for macOS, MSYS2 with its packages, gas-preprocessor), with the layers that use it in
      `jobs`;
    - an `[[apt]]` entry for each apt package Task 3 approved, with its `jobs` and no version.
  - `pins/toolchain.toml`: one LLVM component, version 23.1.5, with one entry in `assets` per
    platform (the `.tar.zst` archives on macOS and Linux) and `assets.source`, the
    `llvm-project-{version}.src.tar.xz` from which Task 12 builds libc++ on Linux. On Windows,
    the LLVM release is used for `llvm-readobj` and `llvm-nm` only.
  - `pins/keys/llvm-release-keys.asc`: the OpenPGP keys from
    `https://releases.llvm.org/release-keys.asc`, listed in `REUSE.toml`, against which Task 12
    verifies each LLVM archive's `.sig`.
  - `pins/base.toml`: the approved base libraries.
  - Every entry carries a `# renovate:` marker, except the `[[apt]]` entries, which have no
    version to move. The Xcode pin carries one too, with a datasource,
    if Renovate has one for it; otherwise it is left to Task 25, which asks the developer. Then
    run `bun src/pin-sums.ts pins`.
- [ ] **Step 6: Write `renovate.json`.** Follow zganda's settings: `minimumReleaseAge` of
  `"3 days"`, automerge, and the commit body with trailers. Add:
  - a `customManagers` regex manager over `pins/*.toml`, reading the `# renovate:` markers;
  - `postUpgradeTasks` running `bun src/pin-sums.ts pins`, with `fileFilters` `["pins/*.toml"]`;
  - a package rule that groups LLVM with nothing else.
- [ ] **Step 7: Run `bun test`, then `mise exec -- just ci`.** Expected: PASS.
- [ ] **Step 8: Commit.** Commit `pins: add the pin table, its loader and the checksum filler`.

### Task 7: Fetching, verifying, unpacking and patching

**Files:**
- Create: `src/fetch.ts`, `test/fetch.test.ts`

**Interfaces:**
- Consumes: `Component`, `Source`, `sourceOf` (Task 6); `PlatformId` (Task 4); `sha256File`,
  `RefusalError` (Task 1).
- Produces:

```ts
export function fetchSource(s: Source & { name: string; version: string }, key: PlatformId | "source",
  cacheDir: string): Promise<string>;                                          // verified archive path
export function unpackSource(archive: string, dest: string): Promise<string>;  // the single top directory
export function applyPatches(c: Component, sourceRoot: string, repoRoot: string): Promise<void>;
```

- [ ] **Step 1: Write the failing tests.** They use a local `Bun.serve`.
  - A matching tarball is returned from the cache on the second call without a request; the
    server counts the requests.
  - A tarball whose hash differs is refused. The message names the expected and the actual hash,
    and the downloaded file is gone afterwards.
  - An empty pinned `sha256` is refused before any download.
  - A patch whose file hash differs from its pin is refused before it is applied.
  - A patch that does not apply is refused, naming the patch.
  - A patch applied to a source tree inside a directory nested in a git repository changes the
    file's bytes. (`git apply` run inside another repository's worktree can skip a patch and
    still exit 0.)
  - `unpackSource` of an archive with one top directory returns that directory; an archive with
    two top-level entries is refused.
- [ ] **Step 2: Run `bun test test/fetch.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Download to `<cache>/<name>-<version>.part`, verify, then rename.
  - Unpack `.tar.xz`, `.tar.gz`, `.tar.bz2` and `.tar.zst` with the build environment's `tar`.
    On Windows that is bsdtar: unpacking need not be reproducible, only packing does. A `.tar.zst`
    is decompressed with `zstd -d --long=31`: LLVM's archives use a 1 GiB window, which plain
    `zstd -d` refuses.
  - Apply patches with `git apply -p1`, run with the source root as its working directory and
    `GIT_CEILING_DIRECTORIES` set to the source root's parent.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `driver: fetch, verify and patch sources`.

### Task 8: Layers and their identities

**Files:**
- Create: `src/layers.ts`; `src/identity.ts`, which re-exports the identity modules below, so a
  caller imports from it alone; `src/build-code.ts` (`BUILD_CODE`, `BUILD_TOOLS`, reading the
  repository); `src/build-pin.ts` (`BuildPin`); `src/layer-environment.ts` (the environment and
  its key names); `src/probe.ts` (the MSVC probe) and `src/apt-probe.ts` (the apt probe).
- Create: `test/identity.test.ts`, `test/identity-scope.test.ts`, `test/layers.test.ts`,
  `test/probe.test.ts`, and their helpers `test/identity-support.ts` and `test/apt-fixture.ts`.
  The lint's limits (300 lines a file, 3 parameters a function) shape the split.

**Interfaces:**
- Consumes: `LayerName`, `Component`, `Environment`, `AptPackage`, `componentsOf` (Task 6); `Variant`,
  `PlatformId`, `PLATFORMS` (Task 4); `RefusalError` (Task 1).
- Produces:

```ts
export interface LayerSpec { name: LayerName; scope: "platform" | "variant" | "all"; below: LayerName[] }
export const LAYERS: readonly LayerSpec[];   // in build order; `below` holds the direct edges only
export function layerKey(layer: LayerSpec, v?: Variant): string;
  // RefusalError when `v` is absent and the scope is not "all"
export function closureOf(layer: LayerName): LayerName[];
  // every layer beneath, directly or not, in build order
export function layersOfVariant(v: Variant): { layer: LayerName; key: string }[];
  // "every layer of a variant": every layer with its key, in build order, `fonts@all` included,
  // and `dictionaries@all` on Linux only
export const BUILD_CODE: readonly string[];  // globs of tracked files every identity hashes; "!" excludes
export const BUILD_TOOLS: readonly string[]; // the mise.toml tools a build runs, by name
export const IDENTITY_SCHEME: number;        // hashed into every identity; raise it to rebuild all
export type BuildPin = Readonly<Record<string, unknown>>;  // a Component without its describing fields
export function buildPinOf(c: Component): BuildPin;
  // driven by a table typed `Record<keyof Component, "build" | "describes">` in src/build-pin.ts,
  // so a field added to Component does not compile until it is placed; "describes" are
  // producer, license, purl, cpe and url, and each asset keeps only its sha256
export interface IdentityInputs {
  scheme: number; layer: LayerName; key: string; pins: BuildPin[]; files: Record<string, string>;
  below: Record<string, string>; environment: Record<string, string>;
}
export interface IdentitySources { pins: Component[]; env: Environment; probed: Probed; repoRoot: string }
export interface LayerSources extends IdentitySources {
  below: Record<string, string>;  // "<layer>@<key>" of each layer directly beneath → identity
}
export interface MsvcProbe { vcToolsVersion: string; windowsSdkVersion: string; msvcFullVersion: string }
export interface AptProbe {
  packages: Record<string, string>;  // every package of any closure → installed version
  closures: Record<string, string[]>; // each [[apt]] package → its closure, itself included, sorted
}
export interface Probed {
  msvc: Partial<Record<"windows-x64" | "windows-arm64", MsvcProbe>>;
  apt: Partial<Record<"linux-x64" | "linux-arm64", AptProbe>>;
}
export function readProbe(env: Record<string, string | undefined>, clBanner: string): MsvcProbe;
  // `VCToolsVersion` and `WindowsSDKVersion` after vcvarsall, and `_MSC_FULL_VER` from the banner
  // `cl` prints with no arguments ("Version 19.52.37029" gives "195237029");
  // RefusalError when any of the three is missing
export const MSVC_KEYS = { toolset: "msvc_toolset", sdk: "windows_sdk", fullVersion: "msvc_full_version" } as const;
  // the keys of the three in IdentityInputs.environment and LayerRecord.environment
export const DPKG_QUERY_FORMAT: string;
  // "${Package}\t${db:Status-Abbrev}\t${Version}\t${Pre-Depends}\t${Depends}\t${Provides}\n"
export function readAptProbe(dpkgQuery: string, wanted: AptPackage[]): AptProbe;
  // parses `dpkg-query -W -f "$DPKG_QUERY_FORMAT"` after every `[[apt]]` package is installed,
  // and computes each wanted package's dependency closure; RefusalError when a wanted package is
  // not installed, or a dependency in a closure is satisfied by nothing installed
export function aptVersionsOf(probe: AptProbe, names: string[]): Record<string, string>;
  // "apt:<package>" → installed version, for every package in the closures of `names`
export const APT_KEY_PREFIX = "apt:";
export const ENVIRONMENT_KEYS = { linuxContainer: "linux_container", sourceDateEpoch: "source_date_epoch",
  variant: "variant", xcode: "xcode" } as const;
export const MISE_KEY_PREFIX = "mise:";      // "mise:<tool>" → the version mise.toml pins
export const TOOL_KEY_PREFIX = "tool:";      // "tool:<name>" → a [[tool]]'s version
export const TOOL_SHA256_SUFFIX = ":sha256"; // "tool:<name>:sha256" → its checksums
  // the environment's key names, which LayerRecord.environment and the SBOM repeat
export function identityOf(i: IdentityInputs): string;  // sha256 hex of canonical JSON, keys sorted
export function belowKeys(layer: LayerSpec, v?: Variant): string[];
  // "<layer>@<key>" of each layer directly beneath, keyed for `v`: the keys `below` must hold
export function gatherInputs(layer: LayerSpec, sources: LayerSources, v?: Variant):
  Promise<IdentityInputs>;
  // `v` is absent exactly for a layer of scope "all". RefusalError when a variant is given for an
  // "all" layer, when `sources.below` does not hold exactly `belowKeys(layer, v)`, or when a
  // Windows layer's platform is missing from `probed.msvc`, or a Linux layer's from `probed.apt`
export function allIdentities(sources: IdentitySources): Promise<Map<string, string>>;
  // "<layer>@<key>" → identity, for every layer and key, in build order
```

  The layers in build order, with their scope and the layers beneath each:

  | Layer | Scope | Below |
  | --- | --- | --- |
  | `toolchain` | platform | (none) |
  | `base` | variant | `toolchain` |
  | `icu` | variant | `base` |
  | `media` | variant | `base` |
  | `qt-tools-base` | platform | `toolchain`, `base`, `icu` (built from the platform's release-at-baseline variant) |
  | `qt-tools-rest` | platform | `qt-tools-base` (likewise) |
  | `qt-base` | variant | `icu`, `qt-tools-rest` |
  | `qt-declarative` | variant | `qt-base` |
  | `qt-rest` | variant | `media`, `qt-declarative` |
  | `qtpdf` | variant | `qt-rest` |
  | `kde` | variant | `qt-rest` |
  | `fonts` | all | (none) |
  | `dictionaries` | all | (none) |

  The host's Qt is two layers because one took 235 minutes on `windows-2025` (Task 16):
  `qt-tools-base` holds qtbase and qtshadertools, `qt-tools-rest` holds qtdeclarative and qttools,
  both installed under `host/`. The variant's Qt holds the same modules and more, so it is three
  layers (Task 16): `qt-base` holds qtbase and qtshadertools, `qt-declarative` holds
  qtdeclarative, and `qt-rest` holds the other modules of spec §5.4, with the `media` layer below
  it for Qt Multimedia's FFmpeg and Qt Image Formats' libraries.

  `layerKey` returns the platform id for platform scope, the variant id for variant scope, and
  `"all"` for `fonts` and `dictionaries`, which take no variant.

  A layer is unpacked onto every layer of `closureOf`, each keyed for the same variant: `kde` for
  `linux-x64-debug` needs `toolchain@linux-x64`, `base@linux-x64-debug`, `icu@linux-x64-debug`,
  `media@linux-x64-debug`, `qt-tools-base@linux-x64`, `qt-tools-rest@linux-x64`,
  `qt-base@linux-x64-debug`, `qt-declarative@linux-x64-debug` and `qt-rest@linux-x64-debug`. The identities still
  chain through the direct edges in `below`.

  `BUILD_CODE` lists the files that affect the bytes a layer produces: every file git tracks
  under `src/` (`git ls-files`, never the worktree), except these, which do not:
  - `src/sbom/**`, `src/oci.ts`, `src/publish.ts`, `src/compare.ts`;
  - `src/smoke.ts`, `src/desktop.ts`, `src/plan.ts`, `src/blocked.ts`, `src/pin-sums.ts`;
  - the read-only checks `src/checks/hardening.ts`, `src/checks/needs.ts`, `src/checks/llvm.ts`,
    `src/checks/ffmpeg.ts` and `src/checks/relocatable.ts`;
  - the identity machinery, which decides identities and builds nothing: `src/identity.ts`,
    `src/build-code.ts`, `src/build-pin.ts`, `src/layer-environment.ts`, `src/probe.ts`,
    `src/apt-probe.ts` and `src/runtime-packages.ts`. A change to it that changes no input but must rebuild raises
    `IDENTITY_SCHEME`.

  The layer's patch files are hashed with it. The workflows are not. `pins` holds each
  component's `BuildPin`, not the producer, licence, purl, CPE or download address, which only
  describe it: the checksum pins the bytes. The packages the build code loads at run time
  (`package.json`'s `dependencies`, tar-stream, and everything they need) enter every layer's
  `environment` as `npm:<lock key>` → `<version> <integrity>`, read from `bun.lock` by
  `src/runtime-packages.ts`; development packages do not.

  `environment` holds, under the key names `ENVIRONMENT_KEYS`, `MISE_KEY_PREFIX`,
  `TOOL_KEY_PREFIX`, `TOOL_SHA256_SUFFIX`, `MSVC_KEYS` and `APT_KEY_PREFIX` give:
  - the id of the variant the layer is built as, for a layer that is not of scope "all";
  - on Linux, the container digest;
  - on macOS, the Xcode version;
  - on Windows, the MSVC toolset, Windows SDK and compiler full version from `probed` for the
    layer's platform, under the keys of `MSVC_KEYS`;
  - `source_date_epoch`;
  - the versions in `mise.toml` of the tools in `BUILD_TOOLS` (`bun`, `cmake`, `ninja`, `uv`,
    and from Task 10 `python` and `pipx:meson`), never the whole `[tools]` table;
  - the version and `sha256` of each `[[tool]]` whose `jobs` include the layer and whose
    `platforms`, when given, include the layer's platform;
  - on Linux, under `APT_KEY_PREFIX`, the installed version of every package in the dependency
    closure of the `[[apt]]` packages whose `jobs` include the layer, from `probed.apt` for the
    layer's platform (`aptVersionsOf`). The closure follows Pre-Depends and Depends,
    recursively, over installed packages: of alternatives (`a | b`), the first in order that is
    installed under its own name or provided by installed packages, as dpkg resolves it, and for
    a provided one every installed provider; version constraints are ignored, since dpkg
    checked them. `[[apt]]` entries carry no version (Task 6): the probe job
    reads what the pinned image's archive installs today, so a package that changed, the ones
    apt pulled in included, rebuilds the layers that use it instead of reusing a stale one.

- [ ] **Step 1: Write the failing tests.**
  - `identityOf` is stable when the keys of `files`, `below` and `environment` are given in a
    different order.
  - **Review Focus 1.** Start from one base input. Changing each of the following alone gives a
    new identity:
    - a component's version;
    - its sha256;
    - one option;
    - a patch's sha256;
    - one byte of a `BUILD_CODE` file;
    - an identity below;
    - the key;
    - each environment field;
    - the version of a tool in `BUILD_TOOLS`;
    - the version of a `[[tool]]` whose `jobs` include the layer;
    - for a Windows layer, `vcToolsVersion`, `windowsSdkVersion` or `msvcFullVersion` in
      `probed.msvc`;
    - for a Linux layer, the installed version of one `[[apt]]` package whose `jobs` include it,
      and of one package in its closure, in `probed.apt`;
    - `IDENTITY_SCHEME`.

    There is one test case per field, generated from a list.
  - Changing the version of an `[[apt]]` package whose `jobs` do not include a layer leaves that
    layer's identity unchanged, and changing `probed.apt["linux-x64"]` changes no
    `linux-arm64`, `macos-arm64` or `windows-*` identity.
  - A dependency's version changes the identities of the layers whose closure holds it, and
    only those (and the layers above them); a package in no closure changes none.
  - `readAptProbe` of a captured `dpkg-query` output returns each wanted package's closure,
    following Pre-Depends, alternatives and virtual packages, and throws a `RefusalError` naming
    a wanted package the output lacks or has not installed, or a dependency nothing satisfies.
  - Changing `probed.msvc["windows-x64"]` changes no `macos-arm64`, `linux-*` or `windows-arm64`
    identity.
  - `readProbe({ VCToolsVersion: "", WindowsSDKVersion: "10.0.26100.0\\" }, banner)` throws a
    `RefusalError`, and so does a banner with no version; with both variables set and a captured
    `cl` banner of 19.52.37029 it returns them, the SDK without its trailing backslash, and
    `msvcFullVersion` `"195237029"`.
  - Changing `src/sbom/model.ts`, `src/plan.ts` or any of the seven identity modules, or adding
    a file under `src/` that git does not track, leaves every identity unchanged.
  - Changing a component's licence, purl, CPE, producer, url or an asset's url leaves every
    identity unchanged; changing its name, build, an asset's sha256, `omitted` or `platforms`
    gives a new identity (Review Focus 1 list).
  - A new version of a run-time package, or of a package one needs, changes every identity; a
    new version of a development package changes none. `package.json`'s only run-time
    dependency is tar-stream.
  - Changing `actionlint`'s version in `mise.toml` leaves every identity unchanged.
  - `layerKey(qt-tools-base, linux-x64-release-x86-64-v3)` is `linux-x64`, and the inputs of
    `qt-tools-base` and `qt-tools-rest` are gathered with the baseline level.
  - `layerKey(fonts)` with no variant is `"all"`, and `gatherInputs` for `fonts` accepts no
    variant and refuses one. `layerKey(kde)` with no variant throws a `RefusalError`.
  - `closureOf("kde")` equals `["toolchain", "base", "icu", "media", "qt-tools-base",
    "qt-tools-rest", "qt-base", "qt-declarative", "qt-rest"]`.
  - `layersOfVariant(linux-x64-debug)` contains `fonts@all` and `dictionaries@all`;
    `layersOfVariant(macos-arm64-debug)` contains `fonts@all` and not `dictionaries@all`.
  - `allIdentities` returns 107 keys: 15 for each of the six variant-scope layers, 5 for each of
    the three platform-scope layers (`toolchain`, `qt-tools-base`, `qt-tools-rest`), `fonts@all`
    and `dictionaries@all`.
- [ ] **Step 2: Run the four test files.** Expected: FAIL.
- [ ] **Step 3: Implement the modules of the Files list.** For canonical JSON, sort keys
  recursively and keep array order.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `driver: give every layer a content-hash identity`.

### Task 9: Deterministic archives, layer diffs and relocation

**Files:**
- Create: `src/archive.ts`, `src/checks/relocatable.ts`
- Create: `test/archive.test.ts`, `test/relocatable.test.ts`
- Modify: `.github/workflows/checks.yml`: a `windows-11-arm` job

**Interfaces:**
- Consumes: `sha256File` (Task 1); `LayerName` (Task 6).
- Produces:

```ts
export function snapshot(prefix: string): Promise<Map<string, string>>;  // relative path → sha256
export function addedFiles(before: Map<string, string>, prefix: string): Promise<string[]>;
  // sorted; RefusalError if a file from `before` changed or vanished
export interface PackRequest { layer: LayerName; prefix: string; files: string[]; out: string; epoch: number }
export function packLayer(request: PackRequest,
  deps?: { afterWrite?: (out: string) => Promise<void> }): Promise<{ sha256: string; entries: number }>;
  // `afterWrite` runs between writing and re-reading; tests use it to damage the archive
export function unpackLayer(archive: string, dest: string): Promise<number>;
  // RefusalError when a path of the archive already exists in `dest`
export function findBuildPaths(prefix: string, needles: string[]): Promise<{ file: string; needle: string }[]>;
```

  How packing works:
  - Stream tar-stream's `pack` through `node:zlib`'s `createGzip({ level: 9 })` into the file.
    A streaming gzip has no level above 9. Byte 9 of the gzip header, the operating system,
    is set to 255 ("unknown"), because zlib writes the system it was built for; zlib already
    writes no time and no name.
  - Entries go in sorted path order (UTF-16 code units), each with `mtime` = `epoch`, uid and gid
    0, empty uname and gname, and mode `0o755` when any execute bit is set on disk, `0o644`
    otherwise.
  - Symbolic links are stored as tar symlink entries; a target that is absolute or leaves the
    prefix is refused. `unpackLayer` refuses the whole archive before writing anything when a
    path exists in `dest`, the archive holds a path both as a file and as a directory, or an
    entry is not a file or a link, and makes links last, typed on Windows by what the archive
    says their target is.
  - A failed write (a full disk, an output that cannot be opened) rejects promptly with a
    `RefusalError` naming the layer; memory stays flat in the number of files.

- [ ] **Step 1: Write the failing tests** in `test/archive.test.ts`.
  - The same tree packed twice, a second apart and with the files touched in between, gives
    byte-identical archives.
  - Packing then unpacking into a new directory reproduces every file's bytes, its executable
    bit and every symbolic link.
  - **Review Focus 4.** If the archive written has fewer entries than `files`, or an entry's hash
    differs, `packLayer` rejects. Simulate this by truncating the output between writing and
    re-reading, through `deps.afterWrite`.
  - `addedFiles` returns only new files, and rejects when a file of `before` was modified.
  - Unpacking two archives that hold the same path into one directory is refused, naming the
    path.
- [ ] **Step 2: Write the failing tests** in `test/relocatable.test.ts`.
  - **Review Focus 3.** A `.pc`, a `.prl`, a `.cmake` and a `qt.conf` that contain
    `/__w/build/prefix` are each reported.
  - The same path inside a binary file (with a NUL in its first 8 KiB) is not reported.
  - A `.la` file is reported whatever it contains, because `.la` files are deleted before packing.
- [ ] **Step 3: Run the tests.** Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run the tests again.** Expected: PASS. Then add a `windows-11-arm` job to
  `checks.yml`. It runs `mise install`, then enters the runner's MSVC environment
  (`vcvarsall.bat arm64`, failing unless `VCToolsVersion` and `WindowsSDKVersion` are both set,
  as `docs/SPIKES.md` records),
  then runs `bun test`. Push the work branch and
  confirm the job is green.
- [ ] **Step 6: Commit.** Commit `driver: pack layers reproducibly and refuse build paths`.

### Task 10: Recipes and the build command

**Files:**
- Create: `src/recipes/cmake.ts`, `src/recipes/meson.ts`, `src/recipes/autotools.ts`,
  `src/recipes/configure.ts`, `src/recipes/index.ts`
- Create: `src/build.ts`, `src/layers/index.ts`
- Create: `test/recipes.test.ts`, `test/build.test.ts`, `test/fixtures/hello/` (one tiny CMake
  project)
- Modify: `mise.toml`: add `python` (python-build-standalone, which has a Windows arm64 build)
  and `pipx:meson`, as Task 3 approved them. The Meson recipe is the first user of both, and
  every later layer that runs Meson or Python (fontconfig's and ICU's generators, QtPdf's build)
  takes them from here.
- Modify: `src/build-code.ts`: add `python` and `pipx:meson` to `BUILD_TOOLS` in the same commit
  as `mise.toml`, so that their versions enter every layer's identity; a `BUILD_TOOLS` name that
  `mise.toml` lacks is refused. Add both to `MISE` in `test/identity-support.ts`;
  `test/identity.test.ts`'s generated case for each `BUILD_TOOLS` version then covers them.

**Interfaces:**
- Consumes:
  - `flagsFor`, `Flags`, `Toolchain` (Task 5);
  - `Component`, `optionsFor`, `readPins`, `readEnvironment` (Task 6);
  - `fetchSource`, `unpackSource`, `applyPatches` (Task 7);
  - `LAYERS`, `layerKey`, `belowKeys`, `gatherInputs(layer, sources: LayerSources, v?)`,
    `identityOf`, `readProbe`, `readAptProbe`, `aptVersionsOf`, `DPKG_QUERY_FORMAT`,
    `APT_KEY_PREFIX`, `MSVC_KEYS`, `ENVIRONMENT_KEYS`, `MISE_KEY_PREFIX`, `TOOL_KEY_PREFIX`,
    `TOOL_SHA256_SUFFIX` (Task 8, all from `src/identity.ts`);
  - `snapshot`, `addedFiles`, `packLayer`, `findBuildPaths` (Task 9).
- Produces:

```ts
export interface BuildContext {
  // `variant`, `flags` and `toolchain` are absent exactly when the layer's scope is "all"
  variant?: Variant; component: Component; source: string; build: string;
  prefix: string; flags?: Flags; toolchain?: Toolchain; jobs: number;
}
// `toolchain.cc` and `toolchain.cxx` are absolute paths into the toolchain layer in `prefix`
// (`toolchainOf`, Task 12); hooks find the compilers there.
export interface Step { cmd: string[]; cwd: string; env: Record<string, string> }
export type Recipe = (ctx: BuildContext) => Step[];   // pure: the commands, not their running
export const RECIPES: Partial<Record<BuildSystem, Recipe>>;
  // "qt", "llvm-release", "msvc" and "data" added by later tasks; a missing one is a RefusalError
export interface LayerHook {
  beforeComponent?(ctx: BuildContext): Promise<void>; // the source is unpacked, nothing configured
  afterComponent?(ctx: BuildContext): Promise<void>;  // the build tree still exists
  beforePack?(ctx: { prefix: string; variant?: Variant; flags?: Flags; toolchain?: Toolchain }): Promise<void>;
}
export const HOOKS: Partial<Record<LayerName, LayerHook>>;  // src/layers/index.ts; empty here
export interface LayerRecord {
  layer: LayerName; key: string; identity: string; archiveSha256: string; epoch: number;
  components: { name: string; version: string; sha256: string; options: string[]; patches: Patch[] }[];
  flags: Flags; environment: Record<string, string>; tools: Record<string, string>;
}
```

  The CLI is `bun src/build.ts layer <layer> [--variant <id>] [--identity <hex> --probed <file>]
  --out <dir> [--cache <dir>]`. `--variant` is given for every layer except `fonts` and
  `dictionaries`, and refused for those two. Every layer builds at fixed paths, `BUILD_PATHS` in
  `src/build-paths.ts`: the prefix and the work directory are `/zp/prefix` and `/zp/work` on Linux
  (in the container), `/opt/zp/prefix` and `/opt/zp/work` on macOS, and
  `C:/PROGRA~1/zganda-platform` and `D:/zp/work` on Windows; the Windows prefix lies under
  `C:/Program Files`, which only an administrator can write, so that no other user can plant
  what a compiled-in path names, and is spelled by its 8.3 short name, without a space. A build writes these paths into what it produces (Qt compiles its
  prefix in; clang writes source paths into ThinLTO bitcode), so the same paths everywhere keep
  an archive's bytes independent of the checkout. `--deps` and `--work` may name them but are
  refused for any other path; `flagsFor`'s `buildRoot` is the work directory. `--identity` and
  `--probed` (the plan's assembled `Probed`, as JSON) come together or not at all. The command:
    1. reads the pins with `readPins("pins", { forBuild: true })`, and unpacks nothing itself;
       the fixed prefix already holds the layers below, with their records,
       `<layer>-<key>.record.json`. On Windows it reads its own
       toolset with `readProbe(process.env, <banner of cl>)`; on Linux it runs
       `dpkg-query -W -f "$DPKG_QUERY_FORMAT"` and reads its own `AptProbe` with
       `readAptProbe(<output>, own)`, where `own = env.apt.filter((a) => a.jobs.includes(layer))`:
       a layer job installs only its own packages. It then computes the identity with
       `gatherInputs(LAYERS entry, { pins, env, probed, repoRoot: ".", below }, variant)`, where
       `probed` holds the probe it just read for its own platform, and `below` maps each of
       `belowKeys(layer, variant)` to the identity in that layer's record in the prefix. So
       the identity hashes the same apt closure, `aptVersionsOf(probe, own names)`, as the
       plan's did (Task 8). A `--probed` without this platform's probe is refused first. When
       `--identity` differs from the identity it computes, it refuses, naming both and the
       `apt:` or MSVC entries that differ between the environment `--probed` gives and its own:
       the runner's toolset or packages are not the ones the plan saw.
       The record's `environment` is the identity's `environment`, so the installed versions of
       the whole closure are recorded under `APT_KEY_PREFIX`;
    2. builds each component in file order into that prefix, running the layer's
       `HOOKS[layer].beforeComponent` before each and `HOOKS[layer].afterComponent` after each;
    3. deletes `.la` files;
    4. runs `findBuildPaths`;
    5. runs `HOOKS[layer].beforePack`;
    6. packs the added files to `<out>/<layer>-<key>.tar.gz`;
    7. writes `<out>/<layer>-<key>.record.json`.

  The `plan` command lives in `src/plan.ts` (Task 14), so that changing it changes no layer's
  identity.

- [ ] **Step 1: Write the failing tests** in `test/recipes.test.ts`, on pure `Step[]` output.
  - The `cmake` steps contain:
    - `-G Ninja`;
    - `-DCMAKE_BUILD_TYPE=Release` for release, `RelWithDebInfo` for ASan and `Debug` for debug,
      for the packages that read it;
    - each of `-DCMAKE_C_FLAGS_RELEASE=`, `-DCMAKE_CXX_FLAGS_RELEASE=`,
      `-DCMAKE_C_FLAGS_RELWITHDEBINFO=`, `-DCMAKE_CXX_FLAGS_RELWITHDEBINFO=`,
      `-DCMAKE_C_FLAGS_DEBUG=` and `-DCMAKE_CXX_FLAGS_DEBUG=`, set empty, so that `Flags` is the
      only source of flags;
    - `-DCMAKE_INSTALL_PREFIX=<prefix>`, `-DCMAKE_PREFIX_PATH=<prefix>`;
    - `-DBUILD_SHARED_LIBS=OFF`, `-DCMAKE_POSITION_INDEPENDENT_CODE=ON`;
    - `-DCMAKE_C_FLAGS=<joined cflags>`, `-DCMAKE_CXX_FLAGS=<joined cxxflags>`;
    - `-DCMAKE_EXE_LINKER_FLAGS`, `-DCMAKE_SHARED_LINKER_FLAGS` and
      `-DCMAKE_MODULE_LINKER_FLAGS`, each `=<joined ldflags>`; on Windows release,
      `-DCMAKE_STATIC_LINKER_FLAGS=/LTCG`;
    - `-DCMAKE_C_COMPILER`, `-DCMAKE_CXX_COMPILER`, `-DCMAKE_AR` and `-DCMAKE_RANLIB` from
      `Toolchain` (`llvm-ar`, so that ThinLTO's bitcode archives get an index);
    - on Windows, `-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`, matching `WINDOWS_CRT` (`/MT`),
      in every variant;
    - then the component's `optionsFor`, last, so a component can override;
    - then `cmake --build` and `cmake --install`.
  - The `meson` steps contain `--default-library=static`, `--buildtype=plain`,
    `-Db_pie=true`, `--prefix=<prefix>` and `--libdir=lib`.
  - The `autotools` steps run `./configure --prefix=<prefix> --enable-static --disable-shared`,
    then `make -j<jobs>` and `make install`.
  - The `meson` and `autotools` steps have `CC`, `CXX`, `AR`, `RANLIB`, `CFLAGS`, `CXXFLAGS` and
    `LDFLAGS` in their environment, from `Toolchain` and `Flags`.
  - The `configure` steps, FFmpeg's style, contain `--prefix=<prefix>`, `--cc=<cc>`,
    `--cxx=<cxx>`, `--ar=<ar>`, `--extra-cflags=<joined cflags>` and
    `--extra-ldflags=<joined ldflags>`.
  - No recipe's steps, for any variant, contain `-O3`; on Windows, none contains `/RTC`.
  - Every step's environment has `SOURCE_DATE_EPOCH`.
- [ ] **Step 2: Write the failing test** in `test/build.test.ts`. A fixture layer of one tiny
  CMake project from `test/fixtures/hello/`, built with the host's compiler, produces:
  - an archive;
  - a record whose `identity` equals
    `identityOf(await gatherInputs(layer, { pins, env, probed, repoRoot, below }, variant))`;
  - a second build of the same inputs with the byte-identical archive.

  A second case asserts that building a layer whose component's `build` has no entry in
  `RECIPES` throws a `RefusalError` naming the build system.

  This test runs on the hosts that have a compiler. In `checks.yml` that is every job: the Linux
  runner image ships one, and the Windows job enters the MSVC environment first (Task 9).
- [ ] **Step 3: Run the tests.** Expected: FAIL.
- [ ] **Step 4: Implement the recipes and `src/build.ts`.**
- [ ] **Step 5: Run the tests again.** Expected: PASS.
- [ ] **Step 6: Commit.** Commit `driver: build a layer from its recipes into one archive`.

### Task 11: Binary checks for hardening and needed libraries

**Files:**
- Create: `src/checks/hardening.ts`, `src/checks/needs.ts`
- Create: `test/hardening.test.ts`, `test/needs.test.ts`
- Create: `test/fixtures/bin/`: small executables built from `hello.c` by
  `test/fixtures/bin/make.sh` (macOS and Linux) and `make.ps1` (Windows), once hardened and once
  with each hardening flag removed, for ELF x64, ELF arm64, Mach-O arm64, PE x64 and PE arm64.
  Each runner builds its own format in a one-off workflow, `.github/workflows/fixtures.yml`,
  which is deleted once the binaries are published. The scripts record the compiler and flags
  used. The binaries are not committed (developer's decision, 2026-12-10): they are packed into
  one reproducible archive, published as the prerelease asset `fixtures-binary-checks-<n>`, named
  by URL and sha256 in `test/fixtures/bin/fixtures.toml`, and unpacked by `just setup` into
  `build/fixtures/bin/`. Each set's `build.txt` is committed beside the scripts.
- Modify: `.github/workflows/checks.yml`: `llvm-readobj` for the tests
- Modify: `src/build.ts`: check the binaries a layer adds

**Interfaces:**
- Consumes: `Toolchain.readobj` (Task 5), `Variant` (Task 4), `fetchSource` (Task 7).
- Produces:

```ts
export interface Finding { file: string; missing: string }
export function checkHardening(file: string, v: Variant, readobj: string): Promise<Finding[]>;
export function neededLibraries(file: string, readobj: string): Promise<string[]>;  // sorted
export function compareNeeds(found: string[], expected: string[]): { extra: string[]; missing: string[] };
```

  The `missing` values, by format:
  - ELF:
    - `pie`;
    - `bind-now`;
    - `relro`;
    - `nx-stack`;
    - `stack-protector` (an import of `__stack_chk_fail`);
    - `fortify` (any `__*_chk` import when the binary imports a fortifiable function; skipped for
      ASan variants);
    - `cet` (the IBT and SHSTK properties, on x64);
    - `bti-pac` (the BTI and PAC properties, on arm64).
  - Mach-O: `pie` and `stack-protector`.
  - PE:
    - `dynamic-base`;
    - `high-entropy-va`;
    - `nx-compat`;
    - `guard-cf`;
    - `cet-compat` (x64 only).

    No `gs` check (developer's decision, 2026-12-10): under `/MT` the static C runtime supplies
    the security cookie, so `/GS-` cannot be seen in the binary; the flags test asserts `/GS` for
    every Windows variant instead. The published fixtures still hold an unused `no-gs.exe` until
    they are next rebuilt.

  All of them are read with `llvm-readobj`, with the options of the format: ELF `--file-headers
  --program-headers --dynamic-table --notes --needed-libs --dyn-syms`; Mach-O `--file-headers
  --needed-libs --symbols`; PE `--file-headers --needed-libs --coff-imports
  --coff-debug-directory`. (LLVM 23 has no `--macho-dylib-id`.)
  - Linux arm64 has no `bti-pac` check: glibc 2.39's start files carry no BTI or PAC property, so
    lld leaves it out of every binary (developer's decision, 2026-12-10; entry in
    `docs/REGISTER.md`). `-mbranch-protection=standard` stays in the flags.
  - Linux x64 keeps `cet`: `src/crt.ts` builds compiler-rt's `crtbegin.c` and `crtend.c` from the
    pinned llvm-project source with the variant's flags, and the toolchain layer (Task 12) puts
    them in place of the release archive's `clang_rt.crtbegin.o` and `clang_rt.crtend.o`, which
    lack IBT and SHSTK.

- [ ] **Step 1: Write the failing tests.**
  - Each fully hardened fixture gives no findings.
  - Each fixture built without one flag gives exactly the one matching finding.
  - `neededLibraries` of the ELF fixture equals `["libc.so.6"]`.
  - `compareNeeds(["a","b"], ["b","c"])` equals `{ extra: ["a"], missing: ["c"] }`.
- [ ] **Step 2: Run `bun test test/hardening.test.ts test/needs.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `src/build.ts layer` runs `checkHardening` on every executable and shared library the layer
    adds, and fails on any finding (spec §5.2: every published binary is checked). It passes over
  only the files that `buildTimeOnly` (`src/checks/build-time.ts`) names for the layer and
  platform, each by its exact path: the toolchain layer's prebuilt LLVM tools and shared
  sanitizer runtimes. A binary a later task
  compiles into any layer must not match that list.
  - In `checks.yml`, each job gets `llvm-readobj` by fetching the pinned LLVM asset of its
    platform with `fetchSource`, cached by its `sha256` with `actions/cache`. LLVM's version stays
    written once, in `pins/toolchain.toml`.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `checks: verify hardening and needed libraries in binaries`.

### Task 12: The toolchain layer

**Files:**
- Create: `src/recipes/llvm-release.ts`, `src/recipes/msvc.ts`, `src/layers/toolchain.ts`,
  `src/checks/llvm.ts`
- Create: `test/llvm.test.ts`
- Modify: `pins/toolchain.toml`: the `llvm-project` source tarball is the LLVM component's
  `assets.source` (Task 6), not a second version
- Modify: `mise.toml`: add `gh`, as Task 3 approved it, for `gh attestation verify`

**Interfaces:**
- Consumes: `RECIPES`, `BuildContext` (Task 10); `Environment`, `sourceOf` (Task 6);
  `fetchSource`, `unpackSource` (Task 7); `readProbe` (Task 8); the `build.yml` workflow
  (Task 14). On macOS the job has zstd built by `src/tools.ts` (Task 14) on PATH. `job.ts fetch`
  (Task 14) downloads each component's asset for the platform only: on Linux it must also fetch
  the LLVM component's `assets.source`, which the libc++ build needs, before the build step. The
  toolchain job is the one layer job whose binary checks cannot use a layer below for
  `llvm-readobj`: it uses the one it is installing.
- Produces:

```ts
export function llvmOfRustc(rustcVerbose: string): string;  // "23.1.5" from `rustc -vV`'s "LLVM version:" line
export function checkLlvm(rustcLlvm: string, platformLlvm: string): void;  // RefusalError when rustc's is newer
export function toolchainOf(prefix: string, platform: PlatformId): Toolchain;
```

  The layer's contents on macOS and Linux:
  - `toolchain/bin/`: `clang`, `clang++`, `lld` (`ld.lld` on Linux), `llvm-ar`, `llvm-ranlib`,
    `llvm-nm`, `llvm-readobj`, `llvm-objcopy`, `llvm-strip`, `llvm-symbolizer`; nothing else of
    the release's 9 GB `bin/`;
  - clang's resource directory, with its sanitizer runtimes;
  - on macOS, `toolchain/lib/libLTO.dylib`, which ld64 loads through `-lto_library` to read
    LLVM 23's bitcode (Xcode's own is older); none of the release's libc++ headers or libraries,
    since macOS uses the system's libc++ and a Qt built against LLVM's headers does not link
    against it;
  - on Linux, static `libc++`, `libc++abi` and `libunwind` **built from `assets.source`**, and
    their headers: `toolchain/include/c++/v1` and the per-target
    `toolchain/include/<triple>/c++/v1/__config_site`. The prebuilt ones in the release archive
    carry no GNU property note and no stack protector (`docs/SPIKES.md`, item 4) and are not
    shipped;
  - `toolchain/toolchain.json`, which records the LLVM version, the container digest (Linux) or
    the Xcode version (macOS), and the flags of the baseline variant.

  On Windows the layer holds:
  - `toolchain/toolchain.json`, with `msvc_toolset` (`VCToolsVersion`), `windows_sdk`
    (`WindowsSDKVersion`) and `msvc_full_version` (`_MSC_FULL_VER`) as the job found them
    (`MSVC_KEYS`, Task 8), and the command that enters them: `vcvarsall.bat <x64|arm64>`, then
    the check that both variables are set. zganda compares its own `_MSC_FULL_VER` with
    `msvc_full_version` (Task 25);
  - `llvm-readobj` and `llvm-nm`, for the checks.

- [ ] **Step 1: Write the failing tests.**
  - `llvmOfRustc` of a captured `rustc 1.100.1 -vV` output returns `"23.1.5"`.
  - `checkLlvm("23.1.5", "23.1.5")` passes, and so does `checkLlvm("23.1.4", "23.1.5")`.
  - `checkLlvm("24.0.0", "23.1.5")` throws, naming both versions.
- [ ] **Step 2: Run `bun test test/llvm.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the checks and the recipes.**
  - `llvm-release` verifies each archive twice, as `docs/SPIKES.md` (item 4) records: its
    detached OpenPGP signature (`<asset url>.sig`) against `pins/keys/llvm-release-keys.asc`,
    and its Sigstore bundle (`<asset url>.jsonl`) with `gh attestation verify <archive> --repo
    llvm/llvm-project --bundle <bundle> --signer-workflow
    llvm/llvm-project/.github/workflows/release-binaries.yml` (the source tarball's signer is
    `release-sources.yml`). Either failing is a `RefusalError`. The `verify-llvm` job of
    `build.yml` checks both for every file the run's toolchain jobs unpack, and every toolchain
    job needs it. Each toolchain job checks its own files' sha256 and Sigstore bundle again,
    in the `beforePrepare` hook, before anything reads them. It unpacks the archive (`zstd -d
    --long=31`, Task 7) and copies only the files listed above into the prefix.
  - On Linux it then builds libc++, libc++abi and libunwind from the verified `llvm-project`
    source with the release's own clang: `cmake -S runtimes
    -DLLVM_ENABLE_RUNTIMES="libcxx;libcxxabi;libunwind"`, static only, PIC, at the platform's
    baseline level, with `LIBCXX_HARDENING_MODE=fast` and the platform's hardening flags
    (`-fcf-protection=full` on x64 or `-mbranch-protection=standard` on arm64,
    `-fstack-protector-strong`, `-fstack-clash-protection`, `-D_FORTIFY_SOURCE=3`). Whether the
    ASan variants also get a libc++ built with `-fsanitize=address` is the builder's call.
  - `msvc` reads the toolset with `readProbe` and writes `toolchain.json`; it installs nothing.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Build the toolchain layer on each of the five runners.** Push the work branch, so
  that Task 14's `build.yml` runs. Expected:
  - an archive and a record per platform;
  - `clang --version` from the unpacked layer prints 23.1.5;
  - on Linux, `llvm-readelf -n` shows the IBT and SHSTK properties (x64) or BTI and PAC (arm64)
    on every member of the built `libc++.a`, `libc++abi.a` and `libunwind.a`, and `llvm-nm`
    finds `__stack_chk_fail` referenced in them.
- [ ] **Step 6: Commit.** Commit `toolchain: publish LLVM, a hardened libc++ and the MSVC record as a layer`.

### Task 13: The base libraries layer

**Files:**
- Modify: `pins/base.toml` (the options of each approved base library)
- Create: `src/layers/base.ts`; Modify: `src/layers/index.ts`, to register its hook
- Create: `test/base-pins.test.ts`
- Create: `patches/<component>/*.patch`, as needed, each listed in `REUSE.toml`. A patch from
  vcpkg keeps its MIT notice. With the first such patch, add `LICENSES/MIT.txt`, unless it
  already exists.

**Interfaces:**
- Consumes: the `toolchain` layer (Task 12), the recipes and `HOOKS` (Task 10), `Flags` (Task 5),
  the `build.yml` workflow (Task 14).
- Produces:
  - a `base` layer per variant. Each holds static libraries, headers, `.pc` files and CMake
    configuration files under `lib/`, `include/` and `share/`. None of these name the build
    path.
  - `share/zganda-platform/flags.json` in each `base` layer: the variant's `Flags`, so that a
    consumer compiles the C inside Rust crates with the same compiler, flags and CPU level
    (spec §5.4). `src/layers/base.ts` writes it in its `beforePack` hook.
  - `flagsJson(f: Flags): string` (`src/layers/base.ts`): canonical JSON, keys sorted.

- [ ] **Step 1: Write the configuration test.** `test/base-pins.test.ts` asserts, for every
  `base` component:
  - its `options` turn off its tests, examples, documentation and command-line programs, where
    the project has such options;
  - `fontconfig` has `-Dsysconfdir=/etc`, `-Dlocalstatedir=/var` and `-Dcache-build=disabled`, so
    it reads the system's and the user's configuration (spec §5.5).
  - `libdbus` builds the library alone (no message bus, no tools), so that Qt links it
    (`dbus_linked=ON`, Task 16);
  - `libcups` (Linux) has `--with-tls=openssl` against the layer's static OpenSSL and
    `--with-dnssd=no`, and installs no programs or server;
  - `openssl` (Linux) is static (`no-shared`), with no programs, tests or documentation; it
    exists for libcups alone;
  - `libcanberra` (Linux) is static with its PulseAudio driver built into the library, against
    the static libvorbis, libogg and libltdl; it links the system's libpulse, shared;
  - `speech-dispatcher` (Linux) builds and installs only its client library, `libspeechd`,
    against the system's GLib (`libglib2.0-dev`, an `[[apt]]` entry); dotconf and libsndfile are
    built only because its `configure` asks for them, and are packed into no layer;
  - `gettext-runtime` (libintl alone, from the gettext release's `gettext-runtime` directory)
    and `libiconv` on Windows are built by the platform's own recipe from their release
    tarballs, configured from MSYS2 with MSVC's `cl` through automake's `compile` and `ar-lib`
    wrappers; on macOS the whole of gettext is built with the toolchain's clang and installs
    `msgfmt` and `msgmerge` for the later layers. On Windows those two come from MSYS2's own
    gettext, which the pinned MSYS2 base holds: jobs find them through `MSGFMT` and `MSGMERGE`,
    and no layer packs them.

  No static GLib or libffi is built: qtbase, QtPdf and the speech client all use the system's
  shared GLib, because two copies of GLib in one process break GObject's type registry.

  It also asserts that `flagsJson` of a `Flags` value parses back to an equal value, with keys
  in sorted order.
- [ ] **Step 2: Run the test.** Expected: FAIL until the pins carry these options.
- [ ] **Step 3: Write the options for each component, and `src/layers/base.ts`.**
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Build the layer for all fifteen variants on the runners,** by pushing the work
  branch so that `build.yml` runs. The job's tools come from `src/tools.ts` (Task 14): pkgconf
  (as `pkgconf` and `pkg-config`) and nasm on PATH, MSYS2 under `MSYS2_ROOT`, not on PATH; a
  recipe runs MSYS2's programs from there. Expected: every job green, every relocation check clean, and
  every archive under the job's disk. On Linux, check with `llvm-nm` that the static OpenSSL's
  symbols are not exported from a test executable linking libcups (`--exclude-libs` for its
  archives if they are), since Qt loads the system's libssl into the same process at run time;
  report to the developer if they cannot be kept apart.
- [ ] **Step 6: Commit.** Commit `base: build the compression, image, text and font libraries`.
- [ ] **Step 7: Open pull request 1 to `main`.** It holds Milestones 0 and 1. Confirm first that
  one run of `build.yml` builds the toolchain and base layers on all five platforms. The body is
  brief. Ask the developer to review it, and do not merge it.

### Task 14: The build workflow

This task runs right after Task 11, before Tasks 12 and 13 (see the note at the top of this
milestone).

**Files:**
- Create: `.github/workflows/layer.yml` (reusable: one layer, one key)
- Create: `.github/workflows/build.yml` (the chain)
- Create: `src/plan.ts` (the `plan` function and command), `src/blocked.ts`
- Create: `blocked.toml` (empty: `blocked = []`)
- Create: `test/plan.test.ts`, `test/blocked.test.ts`
- Modify: `mise.toml`: add `oras`, in the `aqua:` style, as Task 3 approved it

**Interfaces:**
- Consumes: `allIdentities(sources: IdentitySources)`, `IdentitySources`, `Probed`,
  `readProbe`, `readAptProbe`, `DPKG_QUERY_FORMAT`, `LAYERS`, `layerKey`, `closureOf` (Task 8,
  all from `src/identity.ts` and `src/layers.ts`);
  `VARIANTS` and `PLATFORMS` (Task 4); `readPins`, `readEnvironment` (Task 6); `unpackLayer`
  (Task 9).
- Produces:

```ts
// src/blocked.ts
export interface BlockedPlatform { platform: PlatformId; component: string; reason: string; since: string }
export function readBlocked(path?: string): Promise<BlockedPlatform[]>;  // default "blocked.toml"
// src/plan.ts
export interface PlanEntry { layer: LayerName; key: string; variant?: string; runner: string;
  container?: string; identity: string; below: { layer: LayerName; key: string; identity: string }[];
  build: boolean }
export interface Placement { blocked: BlockedPlatform[]; container: string }  // container: env.linuxContainer
export function plan(identities: Map<string, string>, published: Set<string>, placement: Placement):
  Record<LayerName, PlanEntry[]>;
```

  `variant` is the id `build.ts` is given (a platform-scope layer's baseline release variant);
  it is absent for `fonts` and `dictionaries`.

  `published` holds `"<layer>@<key>#<identity>"` strings. It is empty until Task 23.

  An entry's `below` is `closureOf(layer)`, each layer keyed for the entry's own variant, in
  build order: every layer the build must unpack, not only the direct edges. `fonts` and
  `dictionaries` run on `ubuntu-26.04-arm` with an empty `below`.

  The CLI is `bun src/plan.ts --probed <file>`, where the file holds the `Probed` value the probe
  jobs report (below), as JSON; a file, since the two apt probes alone are about 70 KB and Linux
  limits one argument to 128 KiB; it computes the identities with
  `allIdentities({ pins, env, probed, repoRoot: "." })`, the pins read with
  `readPins("pins", { forBuild: true })` and `env` with `readEnvironment()`, and calls `plan`. The JSON
  it prints has one array per layer. These are the `matrix.include` arrays of `build.yml`'s jobs.

- [ ] **Step 1: Write the failing tests** in `test/plan.test.ts`.
  - With nothing published, every entry has `build: true`.
  - With `"toolchain@macos-arm64#<its identity>"` in `published`, that entry has `build: false`,
    and its dependants still list it in `below`. The same layer with a different identity in
    `published` keeps `build: true`.
  - `kde@linux-x64-debug`'s `below` holds `toolchain@linux-x64`, `base@linux-x64-debug`,
    `icu@linux-x64-debug`, `media@linux-x64-debug`, `qt-tools-base@linux-x64`,
    `qt-tools-rest@linux-x64`, `qt-base@linux-x64-debug`, `qt-declarative@linux-x64-debug` and
    `qt-rest@linux-x64-debug`, in that order.
  - Entries of a platform in `blocked` are absent.
  - Every `container` on Linux equals the pinned digest, and the other platforms have none.
  - The CLI refuses a `--probed` value whose `msvc` lacks `windows-x64` or `windows-arm64`, or
    whose `apt` lacks `linux-x64` or `linux-arm64`.
- [ ] **Step 2: Write the failing tests** in `test/blocked.test.ts`. `readBlocked` of a fixture
  with one entry returns it; an unknown key or an unknown platform is refused; the empty
  `blocked.toml` gives `[]`.
- [ ] **Step 3: Run `bun test test/plan.test.ts test/blocked.test.ts`.** Expected: FAIL.
- [ ] **Step 4: Implement `src/plan.ts` and `src/blocked.ts`.** The `plan` command passes
  `readBlocked()` as `blocked`.
- [ ] **Step 5: Write `layer.yml`.**
  - Inputs: `layer`, `key`, `runner`, `container`, `identity`, and `below` (JSON).
  - Steps:
    1. check out the repository;
    2. enter the build environment: on macOS select the pinned Xcode (`sudo xcode-select -s
       /Applications/Xcode_<version>.app`, then check `xcodebuild -version`); on Windows put the
       work directory, `TEMP` and `TMP` under `RUNNER_TEMP` (on `D:`), then run `vcvarsall.bat
       <x64|arm64>` and export its environment to the later steps; on Linux the job already runs
       in the pinned container;
    3. `mise install`, the `[[tool]]` entries whose `jobs` include the layer, and on Linux the
       `[[apt]]` entries whose `jobs` include it, by name (they carry no version; `build.ts`
       refuses if the dependency closure of those packages, as `aptVersionsOf` gives it from
       its own `dpkg-query -W -f "$DPKG_QUERY_FORMAT"`, differs from what the probe saw). When
       an Ubuntu update lands between the probe and a later layer job, that job refuses with a
       message naming the package and both versions, and the run (the nightly included) fails rather than
       build on packages its identity does not describe; the next run probes again and builds
       against the new versions;
    4. download the layers in `below` from this run's artifacts (named
       `layer-<layer>-<key>-<identity>`) into the fixed prefix of `BUILD_PATHS`
       (`/zp/prefix` in the Linux container, `/opt/zp/prefix` on macOS,
       `C:/PROGRA~1/zganda-platform` on Windows) with `unpackLayer`, and put each record, `<layer>-<key>.record.json`, beside
       them there. The macOS job first creates `/opt/zp` with `sudo` and gives it to the
       runner's user;
    5. run `bun src/build.ts layer … --identity <identity> --probed <file>`, where the file holds
       the `Probed` the plan job computed the identities from (passed in as an input), without
       `--variant` for `fonts` and `dictionaries`;
    6. upload the archive and the record as `layer-<layer>-<key>-<identity>`.
  - `timeout-minutes: 330`.
  - Build directories are deleted after each component.
  - Sources are fetched in an earlier step than the build (`bun src/job.ts fetch`). The pinned
    container refuses `unshare` (`docs/SPIKES.md`, "The build workflow's container"), so the
    Linux build keeps the network; Task 25's `docs/ARCHITECTURE.md` states it.
  - Every Linux job (probes, layers, smoke) installs its `[[apt]]` packages with
    `bun src/job.ts apt-install [<layer>]` (`src/apt-install.ts`): `apt-get update`, `upgrade`,
    then `install --no-install-recommends`, so that a package the image holds has the archive's
    version whichever packages a job installs; without the upgrade, a narrow install differs
    from the probe's (`libzstd1`, measured). The probes run it with no layer: every package.
  - The `[[tool]]` entries whose `jobs` include the layer, on its platform, are installed by
    `bun src/tools.ts install --layer <layer> [--variant <id>]` into the fixed tools directory of
    `BUILD_PATHS` (`/zp/tools`, `/opt/zp/tools`, `D:/zp/tools`), outside the prefix, and put on
    PATH through `$GITHUB_PATH`: pkgconf (Meson, static, also as
    `pkg-config`) and zstd (CMake) are built from source; nasm and gas-preprocessor are unpacked
    onto PATH; MSYS2 and its packages are unpacked into `<tools>/msys2/msys64`, exported as
    `MSYS2_ROOT` and not put on PATH, since its tools would replace Git's and Windows' own.
  - A planned build (`--identity`) refuses to start on a machine its identity does not describe
    (`src/host-checks.ts`): on macOS an active Xcode other than `env.xcode`, and anywhere a
    `[[tool]]` of the layer missing from the tools directory, hidden by another copy earlier on
    PATH, or with `MSYS2_ROOT` elsewhere. Workflows are not hashed into identities, so what
    shapes bytes is checked in `src/`. Unpacking the layers below lives in `src/below.ts`, which
    is hashed; `src/job.ts`, which only calls such modules, is not.
  - The plan job uploads the assembled probes once, as the artifact `probed`, which each layer
    job downloads, rather than passing 70 KB through every job's inputs.
  - The Linux image is written with its digest in `container:` (zizmor's `unpinned-images`
    cannot see that an expression is pinned); `test/workflows.test.ts` checks every image a
    workflow names equals `linux_container`, and Renovate moves them in one group. `layer.yml`
    therefore has two jobs, `container` and `runner`, sharing one step list through a YAML
    anchor; a change to the steps changes both.
- [ ] **Step 6: Write `build.yml`.** It runs on `workflow_dispatch` and on pushes to `work/**`.
  It has:
  - one `probe` job on each Windows runner, which runs `vcvarsall.bat <x64|arm64>` and passes
    `readProbe`'s result (from its environment and `cl`'s banner) out as a job output (Windows
    layer identities depend on the image's toolset, which only a Windows runner can read);
  - one `probe` job on each Linux runner, in the pinned container, which installs every
    `[[apt]]` package, runs `dpkg-query -W -f "$DPKG_QUERY_FORMAT"`, and passes
    `readAptProbe(<output>, env.apt)`'s result, every package's dependency closure with the
    installed versions, out as a job output (the packages carry no version, so Linux layer
    identities depend on what the archive installs that day, the packages apt pulls in
    included);
  - one `plan` job, which `needs` the four probes and passes their outputs, assembled into one
    `Probed` value, as `--probed`;
  - one job per layer, each calling `layer.yml` with `strategy.matrix.include:
    ${{ fromJSON(needs.plan.outputs.<layer>) }}`.

  Each layer job:
  - `needs` the jobs of its `below` layers;
  - runs `if: ${{ !cancelled() && !failure() && needs.plan.outputs.<layer> != '[]' }}`, so an
    empty matrix skips without failing.

  Comments explain why each layer is its own job: no job may run more than six hours.
- [ ] **Step 7: Run `mise exec -- just ci`.** actionlint, zizmor and pinact pass.
- [ ] **Step 8: Push `work/milestone-1`.** Expected: the four `probe` jobs and the `plan` job are
  green, and the `toolchain` jobs fail with the `RefusalError` that names `llvm-release`, which
  has no recipe until Task 12; the later layers are skipped. `fonts@all` and `dictionaries@all`,
  which need no toolchain, fail with "installed nothing" until Task 19 gives them components. Tasks 12 and 13 then build their layers through this workflow.
- [ ] **Step 9: Commit.** Commit `ci: chain the layer builds, one job per layer and variant`.

  Pull request 1 is opened at the end of Task 13 (Step 7 there), once Tasks 12 and 13 have built
  their layers through this workflow.

---

## Milestone 2: ICU, media and Qt (pull request 2)

### Task 15: The ICU and media layers

**Files:**
- Create: `pins/icu.toml`, `pins/media.toml`
- Modify: `src/recipes/configure.ts` (Task 10), with what FFmpeg needs beyond the generic recipe
- Create: `src/checks/ffmpeg.ts`, `test/ffmpeg.test.ts`
- Create: `test/fixtures/ffmpeg/config.h`, `test/fixtures/ffmpeg/config_components.h`, captured
  from an FFmpeg build tree of the pinned version
- Create: `src/layers/media.ts`; Modify: `src/layers/index.ts`, to register its hook

**Interfaces:**
- Produces:
  - an `icu` layer per variant: static ICU, with its data in `libicudata.a`;
  - a `media` layer per variant:
    - libwebp and libtiff (for qtimageformats), dav1d, libavif, libheif with libde265, libjxl
      with Highway and lcms2;
    - for KImageFormats' further formats: OpenJPEG (JPEG 2000), OpenEXR with Imath, libdeflate
      and OpenJPH, and LibRaw. OpenEXR would otherwise download libdeflate and OpenJPH during
      its configure, so the pins provide them and the build has no network;
    - FFmpeg, static and decode-only, with libdav1d.
  - `checkFfmpegConfig(configH: string, configComponentsH: string): string[]`: the list of
    violations. It reads `FFMPEG_CONFIGURATION` from `config.h`, and the `CONFIG_*_ENCODER`,
    `CONFIG_*_MUXER` and `CONFIG_*_PROTOCOL` lines set to 1 from `config_components.h`. (With
    `--disable-programs` there is no `ffmpeg` binary to print its configuration.)
  - `relocateText(text: string, kind: "cmake" | "pc" | "pri", prefix: string): string`
    (`src/layers/media.ts`): the three rewrites `docs/SPIKES.md` (item 3) found, which replace
    the build prefix with a path relative to the file:
    - `cmake`: the quoted prefix becomes `"${CMAKE_CURRENT_LIST_DIR}/../../.."`;
    - `pc`: every occurrence becomes `${pcfiledir}/../..`, in the native spelling and in MSYS2's
      (`/c/w/prefix` for `C:/w/prefix`);
    - `pri`: `<prefix>/` becomes `$$[QT_INSTALL_PREFIX]/`.

    Task 16 applies the `cmake` and `pri` kinds to Qt Multimedia's files.

- [ ] **Step 1: Write the failing test.** `checkFfmpegConfig` on the captured fixture pair, each
  file edited in turn to break one rule, reports each of the following:
  - any enabled encoder or muxer;
  - any network protocol (`http`, `tcp`, `tls` and the rest);
  - `--enable-gpl`;
  - `--enable-nonfree`;
  - a missing `--disable-autodetect`.

  It reports nothing for the approved configuration, which enables:
  - the hardware decoders VideoToolbox (macOS), D3D11VA (Windows) and VAAPI (Linux, linked
    directly against the system's shared libva, libva-drm and libdrm, which become needed
    libraries of every Linux binary, by the developer's decision);
  - `--enable-libdav1d`, for software AV1 decoding;
  - the decoders the approved list names.
  `relocateText` of each kind, on a sample holding `/w/prefix` (and for `pc`, also
  `C:/w/prefix` and `/c/w/prefix`), returns text with no spelling of the prefix left, and the
  replacement above in its place.
- [ ] **Step 2: Run `bun test test/ffmpeg.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the check and write the pins.**
  - FFmpeg's `options` begin with `--disable-everything --disable-autodetect --disable-network
    --disable-programs --disable-doc --disable-encoders --disable-muxers`, then enable only what
    is approved.
  - FFmpeg's pin carries `omitted = ["encoders", "muxers", "network protocols", "GPL
    components"]` for the SBOM's VEX statements.
  - FFmpeg installs into the shared prefix, the one Qt is built into, so the `.prl` files Qt
    Multimedia writes name it through `$$[QT_INSTALL_LIBS]` (`docs/SPIKES.md`, item 3).
  - Per platform, as the spike built it: on Linux the toolchain's tools as `--cc`, `--cxx`,
    `--ar`, `--ranlib` and `--nm`, `-fuse-ld=lld`, nasm on x64, and `--enable-vaapi
    --enable-libdrm` (with `libva-dev` and `libdrm-dev` as `[[apt]]` entries); on Windows `--toolchain=msvc --target-os=win64` with `--arch` for the platform
    and `--enable-d3d11va --enable-dxva2`, run from MSYS2 with MSYS2's own `link.exe` off `PATH`
    (it hides MSVC's), and on arm64 with gas-preprocessor driving `armasm64.exe`.
- [ ] **Step 4: Run the test again.** Expected: PASS. Then build both layers on all fifteen
  variants. The `media` layer's `afterComponent` hook (`src/layers/media.ts`) runs
  `checkFfmpegConfig` on FFmpeg's `config.h` and `config_components.h` in the build tree, and
  fails on any violation. It then rewrites FFmpeg's five `.pc` files with `relocateText`, before
  `findBuildPaths` runs, so the relocation check passes.
- [ ] **Step 5: Commit.** Commit `media: build ICU, the image codecs and a decode-only FFmpeg`.

### Task 16: The Qt build-tools layers and the Qt layer

**Files:**
- Create: `pins/qt.toml`, and the patches its components and the base and media components name
  (FreeType's and libtiff's CMake packages for a static build, HarfBuzz's package prefix with
  forward slashes, libxkbcommon's legacy keymap root, qtbase's `FindWrapCups` for a static
  libcups, the release C runtime in every Windows configuration, Qt's prefix in a relocatable
  static build on Apple)
- Create: `src/recipes/qt.ts`, `src/layers/qt.ts`, `src/recipes/llvm-runtimes.ts`
- Create: `src/checks/archive-marks.ts`, `src/checks/mark-exceptions.ts`
- Modify: `src/checks/compiled-paths.ts`, `src/recipes/cmake.ts`, `src/recipes/llvm-release.ts`,
  `src/layers/toolchain.ts`, `src/build-steps.ts`, `src/build-finish.ts`
- Create: `test/qt-options.test.ts`, `test/qt-layer.test.ts`, `test/recipes-qt.test.ts`,
  `test/archive-marks.test.ts`, `test/build-measure.test.ts`; Modify:
  `test/compiled-paths.test.ts`, `test/layers.test.ts`, `test/plan.test.ts`
- Modify: `docs/REGISTER.md`, `docs/ANALYZER-CONFIG.md`, `docs/SPIKES.md`

**Interfaces:**
- Consumes: the `icu`, `media` and `base` layers; `Component`, `optionsFor`, `readPins`
  (Task 6); `relocateText` (Task 15).
- Produces:
  - the host's Qt in two layers per platform, built from the platform's baseline release
    variant and installed under their own top directory, `host/`, so that the host qtbase never
    shares a path with the target Qt's in the one prefix. One layer took 235 minutes on
    `windows-2025`, so it is split in two:
    - `qt-tools-base`: qtbase and qtshadertools (`moc`, `rcc`, `uic`, `qsb` and the rest);
    - `qt-tools-rest`, built on `qt-tools-base`: qtdeclarative (`qmlcachegen`, with its C++
      generation, `qmltc`, `qmltyperegistrar`, `qmlimportscanner`) and qttools' `lrelease`,
      `lupdate` and `lconvert`.

    `QT_TOOLS_MODULES` (`src/recipes/qt.ts`) names the modules of each. A component may name
    more than one layer in its pin (`layer = ["qt-tools-base", "qt-base"]`).
  - the variant's Qt per variant, built on `qt-tools-rest`: the modules of spec §5.4, static,
    configured with `-DQT_HOST_PATH=<prefix>/host`. It holds the host's modules and more, so it
    is three layers, each built on the one before:
    - `qt-base`: qtbase and qtshadertools;
    - `qt-declarative`: qtdeclarative;
    - `qt-rest`: qtsvg, qtimageformats, qtwayland (Linux only), qtmultimedia, qtspeech and
      qttranslations, with the `media` layer below it.

    `QT_MODULES` (`src/recipes/qt.ts`) names the modules of each.
  - Qt's configure options live in `pins/qt.toml`, in each module's `options` and
    `options_<os|kind|platform>`, like every other component's (spec §5.6).
  - `qtOptions(c: Component, v: Variant, hostPrefix: string): string[]` (`src/recipes/qt.ts`):
    `optionsFor(c, v)` plus what is computed, `-DQT_HOST_PATH=<hostPrefix>`. `QT_MODULES`, the
    modules of each layer in order, is the recipe's other computed part.
  - In the toolchain layer on Linux, compiler-rt's builtins are built from the release's source
    with the platform's flags, as libc++ is, over the release's `libclang_rt.builtins.a`: lld
    gives a program the CET or BTI marks only when every object it links has them. The toolchain
    layer checks the archive clang names for the marks.
  - The CMake recipe passes `CMAKE_ASM_FLAGS` from the variant's cflags, so a project's `.S`
    files carry the control-flow marks.
  - The archive marks check (`src/checks/archive-marks.ts`), run on every layer on x64 Linux:
    every object of every archive the layer adds carries IBT and SHSTK, so the layer that built
    an unmarked object is the one refused, not a program much later. `MARK_EXCEPTIONS`
    (`src/checks/mark-exceptions.ts`) excuses exact features in exact archives of one layer,
    component and platform, each with its reason; an exception that excuses nothing in a build
    holding its component is refused as stale. Its one entry today lets FFmpeg's four archives
    and `libdav1d.a` lack IBT alone (their NASM objects take SHSTK only from `x86inc.asm`), with
    a row in `docs/REGISTER.md` that links
    [issue #3](https://github.com/jmap-world/zganda-platform/issues/3).
  - The compiled-paths check searches only data a program loads: debug sections and ELF's symbol
    table (`.symtab`, with its names in `.strtab`) are left out, as Mach-O's already are. NASM
    writes its input path into the symbol table, which never reaches memory.
  - Every component's build prints `built <name> in <s> s, using <MiB> MiB of disk, with <MiB>
    MiB left`, so each job's log gives the time and disk of each module.

- [ ] **Step 1: Write the failing tests** in `test/qt-options.test.ts`. They read the real
  `pins/qt.toml` with `readPins` and assert through `optionsFor(c, v)`, as Task 18's test does.
  - Every variant's qtbase has:
    - `-DBUILD_SHARED_LIBS=OFF`;
    - `-DFEATURE_xcb=OFF`, `-DFEATURE_xlib=OFF`;
    - `-DFEATURE_accessibility=ON`;
    - `-DQT_BUILD_EXAMPLES=OFF`, `-DQT_BUILD_TESTS=OFF`.
  - Every variant's qtdeclarative has `-DFEATURE_qml_network=OFF`.
  - macOS and Windows qtbase have `-DFEATURE_openssl=OFF`. Linux qtbase has
    `-DFEATURE_openssl=ON` and `-DFEATURE_openssl_runtime=ON`: KIO needs Qt's TLS classes, and
    libssl is loaded at run time, never linked (spec §5.4).
  - `qtOptions(qtbase, v, "/p/host")` ends with `-DQT_HOST_PATH=/p/host`.
  - Linux variants have:
    - `-DFEATURE_wayland=ON`;
    - `-DFEATURE_xkbcommon=ON`;
    - `-DFEATURE_dbus=ON` and `-DFEATURE_dbus_linked=ON`, against the `base` layer's static
      libdbus;
    - `-DFEATURE_cups=ON`, against the `base` layer's static libcups;
    - the `xdgdesktopportal` and `gtk3` choice: `xdgdesktopportal` on, `gtk3` off;
    - qtwayland's decoration plugins `adwaita` and `bradient` on, and
      `-DFEATURE_wayland_server=OFF`;
    - `-DFEATURE_glib=ON`, against the system's shared GLib (`libglib2.0-dev`, an `[[apt]]`
      entry), by the developer's decision; the speech client links the same GLib.
  - Windows qtbase has `-DFEATURE_static_compiler_runtime=ON`, Qt 6.12's hybrid C runtime
    option, the name the spike built with (`docs/SPIKES.md`, item 1), and `-DBUILD_WITH_PCH=OFF`
    (MSVC's `/GL` precompiled header bug, a `docs/REGISTER.md` row tracked in
    [issue #2](https://github.com/jmap-world/zganda-platform/issues/2)).
  - qtmultimedia has `-DFEATURE_ffmpeg=ON`, `-DQT_DEPLOY_FFMPEG=OFF`, and on Linux
    `-DFEATURE_gstreamer=OFF`, `-DFEATURE_pipewire=ON` (`INPUT_pipewire=yes`, so that
    `pipewire_symbolloader` loads libpipewire at run time), `-DFEATURE_pulseaudio=OFF` and
    `-DFEATURE_vaapi=ON`; `qtOptions` adds `-DFFMPEG_DIR=<prefix>`.
  - qtimageformats has `-DFEATURE_system_webp=ON` and `-DFEATURE_system_tiff=ON`, against the
    `media` layer's libwebp and libtiff.
  - qtspeech has the speech-dispatcher plugin on Linux and flite off.
  - No variant has a Qt option for forced assertions: debug variants get `QT_FORCE_ASSERTS` as a
    define from `Flags` (Task 5), its one place. Qt's own hardening features are off, since the
    variant's flags carry the platform's.
  - Release variants have `-DFEATURE_ltcg=ON`.
  - `qt-tools-rest` builds `lconvert`, which ECM needs for KDE's Qt catalogues, and
    `qmlcachegen` and `qmltc`.
  - `QT_MODULES` is exactly, in order:
    1. qtbase
    2. qtshadertools
    3. qtdeclarative
    4. qtsvg
    5. qtimageformats
    6. qtwayland (Linux only)
    7. qtmultimedia
    8. qtspeech
    9. qttranslations

  And, in their own files:
  - `LAYERS` holds `qt-tools-base` and `qt-tools-rest` as above, and `allIdentities` gives 107
    keys (Task 8).
  - `unmarkedIn` on captured `llvm-readobj --notes` output names each object lacking IBT or
    SHSTK; `refuseUnmarked` refuses an unexcused object, tolerates and prints an excused one, and
    refuses an exception that excuses nothing in a build holding its component.
  - The compiled-paths check finds the prefix in a loaded section of an ELF program and not in
    its `.symtab` or `.strtab`.
  - A component's build prints its time and disk line, also when its prefix did not exist
    before it.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Write the Qt pins and implement the recipe and checks.**
  - Qt is built with its top-level CMake per module, in the order above, into the shared prefix;
    the host's Qt into `<prefix>/host`. On Linux the host qtbase takes the same qtbase options as
    `qt-base` layer, glib on included, so the host and variant Qt jobs install the same
    development packages: the `[[apt]]` entries whose `jobs` hold every Qt layer.
  - Qt Multimedia is built against the `media` layer's FFmpeg in the same prefix. On Linux it
    needs PipeWire's headers (`libpipewire-0.3-dev`, an `[[apt]]` entry with `jobs = ["qt-rest"]`)
    before it accepts FFmpeg; Qt loads libpipewire at run time, so it is no needed library of
    the binary. `libva-dev` and `libdrm-dev` serve its `vaapi` feature.
  - The variant Qt layers' `afterComponent` hook (`src/layers/qt.ts`) rewrites, with `relocateText`,
    `lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake`
    (`cmake`) and `mkspecs/modules/qt_lib_multimedia_private.pri` (`pri`) after qtmultimedia,
    and `qtbi_orig_prefix` in `lib/cmake/Qt6BuildInternals/QtBuildInternalsExtra.cmake`
    (`cmake`) after qtbase. Without the first, a consumer silently links any FFmpeg left at the
    build path. Any path `findBuildPaths` still finds fails the build; if the `qtpdf` or `kde`
    layer cannot configure against the rewritten `QtBuildInternalsExtra.cmake`, stop and ask the
    developer rather than exempt the file.
- [ ] **Step 4: Run the tests again.** Expected: PASS. Then one `build.yml` run is green for
  toolchain, base, icu, media, `qt-tools-base` and `qt-tools-rest` on all five platforms, and
  `qt-base`, `qt-declarative` and `qt-rest` on all fifteen variants, and `checks.yml` is green.
  Each job finishes within 330 minutes. From the per-component lines and each job's duration and
  peak disk, write a dated section at the end of `docs/SPIKES.md` with every Qt job's time and
  disk, and an estimate per runner for each Qt layer until it is measured.
- [ ] **Step 5: Commit.** Commit `qt: build Qt's tools once per platform and Qt per variant`.

### Task 16b: Variant flags

Each kind of variant is tuned for its purpose: debug for daily development, ASan for fuzzing and
sanitizer test runs, and release for shipping, performance first. The task changes every
identity, so every layer rebuilds once. It keeps the number 16b so that the later tasks keep
theirs.

**Release is performance-first.** Release keeps only the hardening that costs about 1% or less
AND that Chrome, Firefox, Apple and the major Linux distributions ship in their release builds.
Release keeps no hardening beyond that. That is: stack protector strong, `_FORTIFY_SOURCE`,
stack-clash protection, the CET, BTI and PAC marks, CFG, PIE, RELRO with bind-now, libc++'s fast
hardening mode and MSVC's STL hardening. Release takes no `-ftrivial-auto-var-init`, no Spectre
mitigations, no sanitizers and no assertions. The rule is applied from what those projects are
known to ship; no flag is measured.

**Files:**
- Modify: `src/flags.ts`, `src/msvc-flags.ts`, `test/flags.test.ts`
- Modify: `src/recipes/configure.ts` or `pins/media.toml`, for FFmpeg's `--enable-lto=thin`
- Modify: `test/qt-options.test.ts`, for the QML compilers
- Create: `docs/CONSUMING.md`, with its variants section; Task 25 completes the rest
- Modify: `docs/REGISTER.md` for any tolerance, `docs/DEPENDENCIES.md` for the CPUs RCpc
  excludes

**Interfaces:**
- Consumes: `flagsFor(variant, tc, ctx)` (Task 5) and every recipe that reads `Flags`.
- Produces: `flagsFor` with these changes. Confirm each flag against the pinned LLVM 23 and MSVC
  before using it (rule 8).
  - Debug (macOS, Linux): `-fno-omit-frame-pointer -mno-omit-leaf-frame-pointer` and Rust's
    `-Cforce-frame-pointers=yes`; `-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE`;
    on Linux `-gz=zstd` (lld, gdb and lldb read it) and `-fstandalone-debug`. It keeps `-Og -g
    -DQT_FORCE_ASSERTS -D_FORTIFY_SOURCE=3`. Windows debug keeps `/D_MSVC_STL_HARDENING=1`, and
    takes no `_ITERATOR_DEBUG_LEVEL=2`, which needs `/MTd`.
  - ASan (Linux): adds `-DQT_FORCE_ASSERTS`, `-fno-optimize-sibling-calls`,
    `-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_DEBUG` and, to compile flags,
    `-fsanitize=fuzzer-no-link`, so every ASan layer carries fuzzing coverage. UBSan stays
    recoverable (no `-fno-sanitize-recover`). It keeps full `-g` and `-O1`, and no
    `_FORTIFY_SOURCE`.
  - Release: `-DNDEBUG` (`/DNDEBUG` on MSVC), through `Flags`, its one place. The CMake recipe
    blanks the per-configuration flags and Meson builds `plain`, so without it C `assert()`
    stays live in release. Debug and ASan keep assertions.
  - Release on macOS and Linux: `-ffunction-sections -fdata-sections`. Linux links:
    `-Wl,--icf=safe`, `-Wl,-z,pack-relative-relocs`, `-Wl,-O2`; Linux cflags `-fno-math-errno`
    (macOS has it by default). Windows: `/Gw`, with `/Gy` and `/OPT:REF,ICF` set.
  - FFmpeg: `--enable-lto=thin` in macOS and Linux release, so its configure handles inline
    assembly under LTO.
  - CPU tuning: Linux `armv8.2-a` becomes `-march=armv8.2-a+rcpc -mtune=neoverse-n1`, with
    `+rcpc` added to Rust's feature list; Windows `armv8.2-a` becomes `/arch:armv8.2+rcpc`;
    macOS keeps `-mcpu=apple-m1` and adds `-mtune=apple-m5`. Rust gets the matching tuning only
    where rustc has a stable spelling (`-Ztune-cpu` is unstable); otherwise Rust stays untuned
    and `docs/CONSUMING.md` says so. `armv8-a` and the x64 levels are unchanged.
  - The QML compilers: `qt-tools-rest` ships `qmlcachegen`, with its C++ generation (the
    ahead-of-time compiler), and `qmltc` on every platform, so an application can compile its
    QML ahead of time wherever Qt allows. The QML JIT stays at Qt's default, which is on where
    Qt supports it.

- [ ] **Step 1: Write the failing tests** in `test/flags.test.ts`, through `flagsFor`'s public
  result, not a copy of the flag list:
  - each kind's defining flags are present: frame pointers and extensive libc++ hardening in
    debug; `-fsanitize=fuzzer-no-link`, sibling-call optimisation off and `QT_FORCE_ASSERTS` in
    ASan; `-DNDEBUG` in release;
  - release has no sanitizer flag, no `QT_FORCE_ASSERTS`, no `-ftrivial-auto-var-init`, no
    Spectre mitigation and libc++'s fast mode; debug and ASan have no `-DNDEBUG`;
  - ASan has no `_FORTIFY_SOURCE` and no `-fno-sanitize-recover`;
  - Linux `armv8.2-a` names `+rcpc` in C and Rust, Windows `armv8.2-a` names
    `/arch:armv8.2+rcpc`, and `armv8-a` names neither.

  In `test/qt-options.test.ts`, no Qt option turns the QML JIT off, and `qt-tools-rest` builds
  `qmlcachegen` and `qmltc`.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement the flags.** Check that autotools and configure-style components get
  `NDEBUG` too, and that Qt still defines `QT_NO_DEBUG` in release. A build test links a small
  C++ program with the ASan variant's flags and no libFuzzer (the sanitizer runtime's weak
  stubs answer); Task 20 shows a Rust link with cargo-fuzz's coverage flags.
- [ ] **Step 4: Write the variants section of `docs/CONSUMING.md`**, current thinking only:
  - each kind's purpose, and its flags by reference to `src/flags.ts`;
  - the release rule above, word for word;
  - the `armv8.2-a` CPUs that RCpc excludes: Jetson Xavier, Kunpeng 920, Exynos M4 and A64FX
    (also in `docs/DEPENDENCIES.md`);
  - the platforms on which Qt's QML JIT is on;
  - that fuzzers set `UBSAN_OPTIONS=halt_on_error=1`, and a macOS ASan build, if one ever
    exists, sets `ASAN_OPTIONS=detect_stack_use_after_return=1`;
  - the consumer guidance:
    - no per-library `-O3`: under ThinLTO the final link's optimisation level decides code
      generation, so a consumer linking with rustc at opt-level 3 gets O3 there;
    - the platform ships no allocator: the application keeps the system's, tuned (glibc's
      `M_ARENA_MAX` and `malloc_trim` on Linux, the Segment Heap manifest entry on Windows);
      mimalloc v3 in secure mode is the fallback should that prove insufficient; ASan builds
      always use the system allocator;
    - profile-guided optimisation is not in the platform; it happens at the application's
      final link, MSVC PGO first, then AutoFDO or BOLT on Linux;
  - what is not done now, and why: per-library `-O3`, another allocator, PGO and BOLT (the
    application's final link decides); whole-program vtables and virtual function elimination
    (stable Rust cannot join a split LTO unit); `-fPIE` in place of `-fPIC` for the CMake
    archives; and what is never done: `-ffast-math`, `-march=native`, `--icf=all`, `/Qspectre`,
    and removing hardening.
- [ ] **Step 5: Run the tests again.** Expected: PASS. Then one `build.yml` run is green for
  every planned layer on every variant, and `checks.yml` is green. On one built release archive,
  a known `__assert_fail` (or `_assert` on Windows) reference is gone.
- [ ] **Step 6: Commit.** Commit `flags: tune debug, ASan and release for their purposes`.

### Task 16c: Pin the MSVC build

Windows release variants compile with `/GL`, and `/GL` objects link only with the identical
compiler build. GitHub's Windows images roll out Visual Studio updates over weeks, so two jobs of
one run could get different compilers (19.52.37029 and 19.52.37032), and a job whose runner's
compiler differed from the plan's probe was refused. The developer's decision: pin the newest
MSVC, and have Renovate move the pin. It keeps the number 16c so that the later tasks keep
theirs. A Build Tools release that changes the compiler changes every Windows identity; one that
keeps it changes none.

**How a release pins the compiler.** A fixed-version Build Tools bootstrapper installs from its
own release's manifest, which holds one build of each MSVC package. A versioned component such
as `VC.14.52.x86.x64` names only a minor line. A serviced compiler keeps the toolset directory of
the first build of its line (the 19.52.37032 compiler installs into `14.52.37025`), so
`VCToolsVersion` cannot tell builds apart; `cl`'s version is what each job checks. The spike
(`docs/SPIKES.md`, "Pinning MSVC through a Build Tools release") measured the install at about
1.5 minutes on windows-2025 and 2 minutes on windows-11-arm.

**Files:**
- Modify: `pins/environment.toml`, with the `[msvc]` table
- Modify: `src/environment.ts`, `src/probe.ts`, `src/layer-environment.ts`, `src/build-inputs.ts`,
  `src/build-layer.ts`, `src/job.ts`, `src/recipes/msvc.ts`
- Create: `src/build-tools-pin.ts`, `test/build-tools-pin.test.ts`
- Modify: `.github/actions/msvc/action.yml`, `.github/workflows/build.yml`,
  `.github/workflows/layer.yml`, `.github/workflows/checks.yml`, `renovate.json`
- Modify: `test/probe.test.ts`, `test/environment.test.ts`, `test/identity*.ts`,
  `test/plan.test.ts`, `test/build.test.ts`, `test/build-support.ts`, `test/host-checks.test.ts`,
  `test/pin-sums.test.ts` and their fixtures
- Modify: the design's §2, §3, §4, §5.1, §5.6, §7 and §8; `docs/DEPENDENCIES.md`;
  `docs/REGISTER.md`; `docs/SPIKES.md` and `docs/spikes/msvc-pin/`

**Interfaces:**
- Produces: `[msvc]` of `pins/environment.toml`, written once:
  `version` (the Build Tools release), `compiler` (the version `cl` prints), `url` and `sha256`
  (the fixed-version bootstrapper), adjacent and in that order. `readEnvironment` returns it as
  `Environment.msvc: BuildTools`, refusing an empty or malformed key.
- Produces: `MsvcProbe` holds only `windowsSdkVersion`, the one Windows fact not pinned.
  `readProbe(env, clBanner, pinned)` refuses a `cl` whose version is not `pinned`, naming both,
  then reads `WindowsSDKVersion`. `compilerOf(banner)` and `fullVersionOf(compiler)` give `cl`'s
  version and `_MSC_FULL_VER`.
- Produces: a Windows layer's environment holds `msvc_full_version` from the pin and
  `windows_sdk` from the probe; `msvc_toolset` leaves the identity and stays in
  `toolchain.json`, which records what the job found. A build whose identity differs from the
  plan's names only apt packages and the SDK, the keys a runner can change.
- Produces: `bun src/job.ts fetch-msvc [--cache <dir>]` downloads the bootstrapper, checked
  against the pin, and prints `bootstrapper=` and `compiler=` for a step's outputs.
- Produces: the `msvc` action, which needs mise and bun first: it installs
  `VC.Tools.x86.x64` (with `VC.Tools.ARM64` on arm64, `docs/REGISTER.md`) into
  `$RUNNER_TEMP/msvc/install` with `--quiet --wait --norestart --nocache` under
  `Start-Process -Wait`, runs that installation's `vcvarsall.bat`, which enters its one toolset,
  and exports the environment. The probe jobs, every Windows layer job and the Windows tests use
  it; the probe refuses before any layer is built when `cl` is not the pinned compiler.
- Produces: Renovate's `custom.visual-studio-build-tools` datasource (the version directories
  of `manifests/m/Microsoft/VisualStudio/BuildTools` in `microsoft/winget-pkgs`) and a regex
  manager that moves `version` and empties the three keys beneath it. The `pins/*.toml` rule runs
  `bun src/build-tools-pin.ts`, then `bun src/pin-sums.ts pins`: the first fills `url` from the
  release's winget installer manifest and `compiler` from the default toolset packages of the
  release's Visual Studio manifest, which `https://aka.ms/vs/<major>/stable/channel` names while
  the release is the channel's newest; pin-sums fills `sha256` from the bootstrapper.

- [x] **Step 1: Spike** on a throwaway `spike/msvc-pin` branch: install the pinned release on
  windows-2025 and windows-11-arm, print `cl`, `VCToolsVersion` and the time taken; stop if
  arm64 fails or an install passes about 15 minutes.
- [x] **Step 2: Write the tests**, behaviour only, on small hand-written manifests and none that
  depends on a runner image or Microsoft's live manifests: the `[msvc]` refusals of
  `readEnvironment`; `readProbe` refusing another `cl`; `compilerOf` and `fullVersionOf`; the
  identity changing with the pinned compiler and the SDK, and not across platforms;
  `build-tools-pin`'s table filling and the refusals of its three parsers; pin-sums filling the
  `[msvc]` checksum.
- [x] **Step 3: Implement** the pin, the reader, the probe, the identity, the action, the
  workflows, Renovate's datasource and manager, and `build-tools-pin`. Run `build-tools-pin` and
  pin-sums on a copy of `pins/environment.toml` with the three keys emptied: they write the
  committed values back.
- [x] **Step 4: Update the documents** to state the current design.
- [x] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: CI.** `checks.yml` is green, and in one `build.yml` run both Windows probes
  install the pinned release and pass, and the Windows layer jobs build with it.
- [x] **Step 7: Commit.** Commit `msvc: pin the compiler through a Build Tools release`.

### Task 17: The QtPdf layer

Qt WebEngine is released apart from Qt, with its own version line; QtPdf is built from its
source with WebEngine off. Task 2 built it on all five runners (`docs/SPIKES.md`, item 2).

**Files:**
- Modify: `pins/qt.toml`: add the `qtwebengine` component with `layer = "qtpdf"`, version
  6.140.0 under its own `# renovate:` marker (not in Qt's group: its version is not Qt's), url
  `https://download.qt.io/official_releases/qtwebengine/{minor}/{version}/src/qtwebengine-everywhere-src-{version}.tar.xz`,
  sha256 `82352854a1d01dfe6abeefaf023554e4722c1d7df48ba3ce0078f6c0a9c7e1a3`, and its options.
- Modify: `src/recipes/qt.ts`
- Create: `src/layers/qtpdf.ts`; Modify: `src/layers/index.ts`, to register its hook
- Modify: `test/qt-options.test.ts`; Create: `test/qtpdf.test.ts`
- Modify: `renovate.json`: a package rule that keeps `qtwebengine` out of Qt's group

**Interfaces:**
- Consumes: `qtOptions` (Task 16); `optionsFor`, `readEnvironment` (Task 6); `Flags`,
  `Toolchain` (Task 5); `HOOKS` (Task 10).
- Produces:
  - a `qtpdf` layer per variant, holding static `Qt6Pdf` and `Qt6PdfQuick`;
  - `qtPdfBuild(v: Variant, f: Flags, tc: Toolchain): { flags: Flags; toolchain: Toolchain }`
    (`src/recipes/qt.ts`): on macOS, Xcode's `clang` and `clang++` (from `xcrun --find`) in place
    of LLVM's, and the flags without `-flto=thin` and `-Wl,-lto_library,…`, since QtPdf accepts
    only AppleClang there and AppleClang's bitcode is not LLVM 23's; elsewhere, its inputs
    unchanged;
  - `clangConfig(f: Flags): string` (`src/layers/qtpdf.ts`): the text of the `clang++.cfg` for
    Linux, holding the libc++ link flags `docs/SPIKES.md` (item 2) lists, between
    `--start-no-unused-arguments` and `--end-no-unused-arguments`;
  - `rewriteRsp(text: string, buildDir: string, style: "cmake" | "prl"): string`
    (`src/layers/qtpdf.ts`): each `@<buildDir>/…/QtPdf_ldir.rsp` and `QtPdf_libs.rsp` becomes
    `@${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/<file>` (`cmake`) or
    `@$$[QT_INSTALL_PREFIX]/lib/cmake/Qt6Pdf/rsp/<file>` (`prl`).

- [ ] **Step 1: Write the failing tests.**
  - In `test/qt-options.test.ts`, for every variant, `optionsFor(qtwebengine, v)` contains
    `-DFEATURE_qtwebengine_build=OFF`, `-DFEATURE_qtpdf_build=ON`,
    `-DFEATURE_qtpdf_quick_build=ON` and `-DFEATURE_qtpdf_widgets_build=OFF`, and on Windows
    exactly one `-DQT_FEATURE_static_runtime=` option. `readEnvironment().tools` has no Node.js
    and no `html5lib`: QtPdf needs neither.
  - Every `webengine_system_*` feature QtPdf defines is set `OFF`, so PDFium uses Chromium's
    bundled copies on every platform, by the developer's decision; the one exception is
    `-DFEATURE_webengine_system_glib=ON` on Linux, the system's shared GLib, which Chromium does
    not bundle. The test lists the features from Qt WebEngine 6.140.0's `configure.cmake`
    (`zlib`, `libpng`, `libjpeg`, `freetype`, `harfbuzz`, `lcms2`, `libopenjpeg2`, `libtiff`,
    `libwebp`, `icu`, `re2`, `opus`, `libvpx`, `snappy`, `minizip`, `libxml`, `libpci`,
    `libudev`, `openh264` and the `ffmpeg` ones) and fails if a pinned version defines one it
    does not set.
  - In `test/qtpdf.test.ts`:
    - `qtPdfBuild` for `macos-arm64-release-apple-m1` gives flags with no `-flto=thin` and no
      `-lto_library`, keeps `-mcpu=apple-m1` and the hardening flags, and names Xcode's
      compilers; for a Linux variant it changes nothing;
    - `clangConfig` contains `-stdlib=libc++`, `-fuse-ld=lld`, `-static-libstdc++` and
      `-lc++abi` inside the no-unused-arguments pair;
    - `rewriteRsp` of a `Qt6PdfTargets.cmake` line and a `libQt6Pdf.prl` line naming
      `/w/build/qtpdf/src/pdf/Release/x86_64/QtPdf_libs.rsp` gives the two forms above, with no
      `/w/build` left.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement the recipe and the hook.**
  - Qt WebEngine is configured as one more Qt module against the prefix, with the options above
    and `webengine_jumbo_build` left on (its default). No Node.js, `html5lib`, gperf, bison or
    flex is installed for it; it needs Python 3.8 or later, Ninja and, on Linux, pkg-config.
    It configures against the `qt-base` layer's rewritten `QtBuildInternalsExtra.cmake` (Task 16); if
    it cannot, stop and ask the developer rather than exempt the file.
  - macOS: the recipe builds with `qtPdfBuild`'s compilers and flags. LLVM's `include/c++` is
    never on the include path. The layer record names the AppleClang version.
  - Linux: in `beforeComponent`, the hook writes `clangConfig(ctx.flags)` as `clang++.cfg` and
    `clang.cfg` in the directory of `ctx.toolchain.cxx` and `ctx.toolchain.cc` (the toolchain
    layer's `clang++` and `clang`, Task 10), because gn, which Qt builds as an ExternalProject,
    ignores `CXXFLAGS` and `LDFLAGS`; `beforePack` deletes both files from the same directory, found
    through its own `toolchain`, so they are not packed. gn asks pkg-config for `dbus-1`;
    `PKG_CONFIG_PATH` points at the prefix, so the base layer's static `dbus-1.pc` answers, as
    the developer decided libdbus is static (`docs/DEPENDENCIES.md`). If gn cannot link the
    prefix's static libdbus, stop and ask the developer; do not install the system's. Task 20's hardening
    check of the smoke binary shows whether the variant's control-flow protection reached pdfium's
    objects; if it did not, the variant's cflags go into the same `.cfg` files.
  - Linux, after install: the hook copies `QtPdf_ldir.rsp` and `QtPdf_libs.rsp` from the build
    tree to `lib/cmake/Qt6Pdf/rsp/`, and rewrites `Qt6PdfTargets.cmake` and `libQt6Pdf.prl` with
    `rewriteRsp`, before `findBuildPaths` runs. Without it, every program linking QtPdf fails
    once the build directory is gone.
  - Windows: QtPdf's configure evaluates qtbase's `static_runtime` feature, which an installed
    qtbase does not export, so `-DQT_FEATURE_static_runtime` is passed explicitly. It is spelled
    `QT_FEATURE_`, the exception to the `-DFEATURE_<name>` rule: Qt reads `FEATURE_<name>` only
    where a feature is defined, and qtwebengine does not define this one, while
    `qt_evaluate_feature` (qtbase's `QtFeature.cmake`) accepts an already set
    `QT_FEATURE_<name>` as the value. The spike passed `OFF`, against a `/MD` qtbase. Pass `OFF`
    first; after the build, `dumpbin /directives` on `Qt6Pdf.lib` must show
    `RuntimeLibrary=MT_StaticRelease`, matching `WINDOWS_CRT`. If it shows `MD_DynamicRelease`,
    pass `ON` and check again. Stop and ask the developer only if neither gives `/MT` objects.
- [ ] **Step 4: Run the tests again, then build all fifteen variants.** If a platform cannot
  build QtPdf at all, stop. Bring it to the developer; `blocked.toml` (Task 14), which Task 24's
  nightly honours, is the route if they confirm.
- [ ] **Step 5: Commit.** Commit `qtpdf: build QtPdf without the rest of WebEngine`.
- [ ] **Step 6: Open pull request 2.** Ask for review, and do not merge it.

---

## Milestone 3: KDE, data and the smoke test (pull request 3)

### Task 18: The KDE layer

Upstream KDE does not support a static build of these packages: it exports neither the QML
plugins nor KDE's Qt plugins, and writes `qmldir` link targets without their namespace. Task 2
linked them statically on all three systems with a patch set (`docs/SPIKES.md`, item 1).

**Files:**
- Create: `pins/kde.toml`. Start from zganda's `kde/pins.toml` (the 31 libraries, versions and
  checksums), leave out KConfigWidgets, KXmlGui and KCMUtils, which nothing kept requires, and
  add:
  - KImageFormats, built with AVIF, HEIF, JPEG XL, JPEG 2000 (OpenJPEG), OpenEXR and LibRaw
    against the `media` layer, and JPEG XR off;
  - KNotifications and KStatusNotifierItem;
  - plasma-integration (Linux only);
  - fcitx5-qt's Qt 6 input-context plugin (Linux only), with its own `-DBUILD_ONLY_PLUGIN=ON`
    and `-DBUILD_STATIC_PLUGIN=ON`, `-DENABLE_QT5=OFF` and `-DENABLE_X11=OFF`;
  - SnoreToast (Windows only), KNotifications' toast back end, a program that KNotifications
    starts, installed in `bin/`.

  breeze-icons is already one of the 31: add `-DWITH_ICONS_LIBRARY=ON` to its options, which
  builds the icons into a resource library (`KF6BreezeIcons`).
- Create: `patches/<name>/*.patch`, the patch set of `docs/SPIKES.md` (item 1), each pinned by
  sha256 in its component's `patches`:
  - from vcpkg (microsoft/vcpkg at `c0706c6ec04ffaa774f72da8d661935ae65848b3`), keeping its MIT
    notice: `kirigami-01-vcpkg-fix-static-dependencies.patch`,
    `ki18n-01-vcpkg-fix-qml-dependencies.patch`, `kiconthemes-01-vcpkg-export-qml-modules.patch`,
    `kcolorscheme-01-vcpkg-fix-static-dependencies.patch`. With the first, add
    `LICENSES/MIT.txt`, unless Task 13 already did;
  - from the spike branch `spike/kde` (`spikes/kde/patches/`): `kirigami-02-no-qml-network.patch`,
    `ki18n-02-static-linktarget.patch`, `kiconthemes-02-static-linktarget.patch`,
    `qqc2-desktop-style-01-static.patch`, `qqc2-desktop-style-02-static-linktarget.patch`,
    `sonnet-01-static-qml-module.patch`, `breeze-01-static-style.patch`,
    `plasma-integration-01-static-theme.patch`, `kguiaddons-01-qt-wayland-wrappers.patch` (Linux),
    `kirigami-addons-01-internal-contains.patch`, `breeze-icons-01-no-dark-check-on-windows.patch`
    (Windows);
  - written here, in place of the spike's two patches that leave loadable modules out:
    `kiconthemes-03-static-engine-plugin.patch`, which builds `KIconEnginePlugin` as a static Qt
    plugin and exports it, and `kwindowsystem-01-static-wayland-plugin.patch` (Linux), which does
    the same for KWindowSystem's Wayland back end, reusing Qt's Wayland protocol wrappers as
    `kguiaddons-01` does. Without them a static program has no KDE icon engine, and on Wayland no
    activation tokens, blur or shadows. If a port proves impossible, stop and ask the developer.
- Create: `cmake/find-installed.cmake`, passed as `CMAKE_PROJECT_INCLUDE` to every Linux KDE
  build: it runs `find_package` for every `KF6*`, Breeze and PlasmaIntegration package already in
  the prefix, because many KF6 package files do not `find_dependency` what their static link
  interface names. Task 20's probe uses it too.
- Modify: `renovate.json`: the KDE group rules, taken from zganda's.
- Create: `test/kde-pins.test.ts`

**Interfaces:**
- Produces:
  - a `kde` layer per variant, holding static KF6 libraries, static QML plugins with their
    `qmldir` and plugin import metadata, and KDE's Qt plugins built as static plugins and
    exported: `Breeze::breeze6` (`StylePlugin`), `KF6::org.kde.desktop`
    (`KirigamiPlasmaFactory`), `KIconEnginePlugin`, and on Linux `KDE::KDEPlasmaPlatformTheme6`
    (`KdePlatformThemePlugin`) and KWindowSystem's Wayland plugin. The two ported plugins keep
    their upstream class names and are exported under these targets:
    - `KIconEnginePlugin` (upstream target `KIconEnginePlugin`), exported as
      `KF6::KIconEnginePlugin` from `KF6IconThemesTargets`;
    - `KWaylandPlugin` (upstream target `KF6WindowSystemKWaylandPlugin`, in
      `src/platforms/wayland/`), exported as `KF6::WindowSystemKWaylandPlugin` from
      `KF6WindowSystemTargets`, Linux only.

    `docs/CONSUMING.md` (Task 25) lists every exported plugin target and class, because consumers
    link the targets and name the classes with `Q_IMPORT_PLUGIN`;
  - `cmake/find-installed.cmake`.

- [ ] **Step 1: Write the failing test.**
  - The common options contain `-DBUILD_SHARED_LIBS=OFF`, `-DBUILD_TESTING=OFF`,
    `-DBUILD_QCH=OFF` and `-DBUILD_PYTHON_BINDINGS=OFF`.
  - The common options do not contain `-DKF_SKIP_PO_PROCESSING=ON`: translations are built, as
    spec §5.4 says.
  - Sonnet has `-DSONNET_USE_QML=ON` everywhere, and `-DBUILD_HUNSPELL=ON` only in its Linux
    options.
  - KNotifications' Windows options build it with SnoreToast (`WITH_SNORETOAST`), and on Linux it
    finds the `base` layer's static libcanberra, as upstream requires.
  - Solid's Linux options contain `-DUDEV_DISABLED=ON`, and KIO's
    `-DCMAKE_DISABLE_FIND_PACKAGE_ACL=ON`.
  - KImageFormats' options contain `-DKIMAGEFORMATS_HEIF=ON`, `-DKIMAGEFORMATS_JXL=ON`,
    `-DKIMAGEFORMATS_JP2=ON` and `-DKIMAGEFORMATS_WITH_KNOWN_CRASHES_JXR=OFF`.
  - fcitx5-qt's `platforms` is `["linux-x64", "linux-arm64"]`, and SnoreToast's
    `["windows-x64", "windows-arm64"]`.
  - plasma-integration's `platforms` is `["linux-x64", "linux-arm64"]`.
  - breeze-icons' options contain `-DWITH_ICONS_LIBRARY=ON`.
  - The common options contain `-DKDE_INSTALL_USE_QT_SYS_PATHS=ON`, so one QML import path and
    one plugin path cover Qt and KDE; the Linux options contain `-DWITH_X11=OFF`,
    `-DWITHOUT_X11=ON`, `-DWITH_WAYLAND=ON` and `-DCMAKE_PROJECT_INCLUDE=` naming
    `cmake/find-installed.cmake`; the Windows options contain
    `-D_tar_executable=C:/Windows/System32/tar.exe` (ECM otherwise packs Kirigami's template with
    Git's tar, which reads `D:` as a remote host).
  - The patch file names of each component equal the list above, in order, and every patch's
    sha256 matches its file. Kirigami's include `kirigami-02-no-qml-network.patch`, since Qt is
    built without `qml-network`.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Write the pins.** Add the patches above under `patches/<name>/`. Further build
  needs from the spike:
  - kstatusnotifieritem: `-DWITHOUT_X11=ON` (it finds the X11 headers itself and includes
    `KWindowInfo`).
  - KDE's i18n macros require `msgfmt` and `msgmerge` on `PATH` in every job that finds
    KF6I18n's package: apt's `gettext` on Linux, the `base` layer's gettext on macOS, and
    MSYS2's gettext on Windows (`MSGFMT` and `MSGMERGE` name them). KDE's FindGettext reads
    neither variable and MSYS2 is not on `PATH`, so the recipe passes both to CMake explicitly
    (`GETTEXT_MSGFMT_EXECUTABLE`, `GETTEXT_MSGMERGE_EXECUTABLE`).
  - On Linux, KWindowSystem needs wayland-protocols 1.46 or later (Ubuntu 24.04 has 1.34): the
    base layer's wayland-protocols must be at least that. The KIO chain needs flex, bison and
    gperf, and the development files of the system's shared libmount, which KCoreAddons and KIO
    link (`libmount-dev`, by the developer's decision), all `[[apt]]` entries.
  - On Windows, breeze-icons' archive must unpack with its symbolic links as native NTFS links,
    or its resource generator stops on duplicate files. Confirm that Task 7's bsdtar does so;
    otherwise unpack that archive with Git's tar under `MSYS=winsymlinks:nativestrict`.
  - On Windows, every project that finds KF6Archive's package needs `ZLIB_LIBRARY` and
    `ZLIB_INCLUDE_DIR` pointing at the base layer's static zlib, whatever its file name.
  - Every KDE project configures against the `qt-base` layer's rewritten
    `QtBuildInternalsExtra.cmake` (Task 16); if one cannot, stop and ask the developer.
  - KIO builds on macOS and Windows, where Qt has no OpenSSL. If it needs Qt's TLS classes there,
    stop and ask the developer.
  - A program the layer ships that links libintl holds gettext's relocatable locale directory as
    a string: add its exact file to the gettext entry of the compiled-path exceptions
    (`src/checks/compiled-path-exceptions.ts`), as for `msgfmt`, and nothing broader.
  - Each patch carries its upstream's licence in `REUSE.toml`: MIT for the vcpkg-derived ones,
    the patched file's licence for the others. The same correction goes to the `docs/spikes/**`
    entry, which marks the archived spike patches GPL-3.0-only.
- [ ] **Step 4: Run the test again.** Expected: PASS. Then build all fifteen variants.
- [ ] **Step 5: Commit.** Commit `kde: build the KDE libraries and desktop integration statically`.

### Task 19: The fonts and dictionaries layers

**Files:**
- Create: `pins/data.toml`: the Noto families, including Noto CJK, with `layer = "fonts"`, and
  LibreOffice's dictionaries, with `layer = "dictionaries"`. Each is a release file with its
  sha256 and `build = "data"`.
- Create: `src/recipes/data.ts`, `test/data.test.ts`

**Interfaces:**
- Consumes: `Recipe`, `BuildContext`, `RECIPES` (Task 10); `layersOfVariant` (Task 8).
- Produces:
  - one `fonts@all` layer, which every variant index lists:
    - `share/fonts/noto/…`;
    - `share/zganda-platform/fonts.json`, which lists every file with its component.
  - one `dictionaries@all` layer, which only the Linux variant indexes list, because the
    dictionaries are bundled on Linux only (spec §5.4):
    - `share/hunspell/<lang>.{aff,dic}`;
    - `share/zganda-platform/dictionaries.json`, likewise.
  - `dataRecipe: Recipe`, registered as `RECIPES.data`, which copies the files of each data
    component into the prefix. Its `BuildContext` has no `variant`, `flags` or `toolchain`.

- [ ] **Step 1: Write the failing test.** For a fixture component of each layer with two files,
  and a `BuildContext` without a variant, `dataRecipe`'s steps place them at the paths above, and
  the layer's `.json` file names both files and the component.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement the recipe.** Build each layer once, on `ubuntu-26.04-arm`, with
  `bun src/build.ts layer fonts` and `layer dictionaries`, without `--variant`.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `data: fetch the Noto fonts and Hunspell dictionaries`.

### Task 20: The smoke program

**Files:**
- Create: `smoke/Cargo.toml`, `smoke/Cargo.lock`, `smoke/build.rs`, `smoke/src/main.rs`,
  `smoke/src/checks.rs`, `smoke/cpp/app.cpp`, `smoke/qml/Main.qml`, `smoke/qml/Compiled.qml`
- Create: `smoke/probe/CMakeLists.txt` and `smoke/probe/imports/imports.qml`: the CMake project
  whose link line the program uses
- Create: `smoke/fixtures/fileapi/`: a CMake file-API reply captured from the probe, for
  `build.rs`'s unit test
- Create: `smoke/fixtures/`: one small file per image format (PNG, JPEG, WebP, TIFF, AVIF, HEIF,
  JXL, JPEG 2000, OpenEXR, a camera raw file, SVG), a one-page PDF, a one-second video (AV1 in MP4, and H.264 in MP4), and an Opus file.
  Each is listed in `REUSE.toml`.
- Create: `smoke/expect/needs-linux-<arch>.txt`, one per Linux platform. (macOS and Windows have
  no list: their needed libraries are checked by where they are, below.) The Linux lists hold exactly:
  glibc's libraries (`libc.so.6`, `libm.so.6`, `libresolv.so.2`, the loader; on arm64 the
  loader, `ld-linux-aarch64.so.1`, is always needed, since it defines the `__stack_chk_guard`
  that the stack protector reads), `libEGL.so.1`,
  `libGL.so.1`, `libwayland-client.so.0`, `libwayland-cursor.so.0`, `libwayland-egl.so.1`, the
  system GLib (`libglib-2.0.so.0`, `libgobject-2.0.so.0`, `libgio-2.0.so.0`,
  `libgthread-2.0.so.0`), `libmount.so.1` (with `libblkid.so.1` behind it), `libva.so.2`,
  `libva-drm.so.2`, `libdrm.so.2` and `libpulse.so.0`, each the developer's decision recorded in
  `docs/DEPENDENCIES.md` ("Shared system libraries" and "Shared, and why"). No libssl, libcrypto,
  libpipewire, libdbus, libcups or libcanberra: OpenSSL and PipeWire are loaded at run time, and
  the rest are static. A library outside the list fails the check, and so does one missing from
  it
- Create: `src/smoke.ts`, `test/smoke.test.ts`
- Create: `.github/workflows/smoke.yml` (reusable)
- Modify: `mise.toml`: add a stable `rust`, with the minimal profile, as Task 3 approved it. It
  is for the smoke program alone, a separate fact from zganda's Rust pin, and Renovate moves it
  (spec §5.1).

  `smoke/Cargo.toml` takes `cxx-qt`, `cxx-qt-lib` and `cxx-qt-build` from the same git revision
  zganda pins (`2e0365c0a18e216b408c484d7a8d80360ddce839` when Task 3 was approved), so the
  smoke test exercises what zganda links; Renovate moves the revision in `smoke/Cargo.lock`.

**Interfaces:**
- Consumes: all layers; `layersOfVariant` (Task 8); `unpackLayer` (Task 9);
  `neededLibraries`, `compareNeeds`, `checkHardening` (Task 11); `checkLlvm` (Task 12);
  `Flags.rustflags` and `Flags.env`, from the variant's `share/zganda-platform/flags.json`
  (Tasks 5 and 13); the KDE Qt plugins and `cmake/find-installed.cmake` (Task 18).
- Produces:
  - `smoke <check>…`: the binary prints `ok <check>` or `FAIL <check>: <reason>` per check and
    exits non-zero on any failure. The checks:
    - `window`: a Kirigami `ApplicationWindow` with an Addons `FormCard` maps under
      `QT_QPA_PLATFORM=offscreen`, with the Breeze style and qqc2-desktop-style, `Kirigami.Theme`
      is a `PlasmaDesktopTheme`, and the icon theme finds `document-open`;
    - `imports`: every QML module the platform ships imports;
    - `images`: every fixture decodes to the expected size;
    - `pdf`: page 1 renders to a non-blank image;
    - `media`: one video frame and one audio buffer decode;
    - `qml-network`: an `Image { source: "http://127.0.0.1:9/x.png" }` ends in
      `Image.Error`, and the engine has no network access manager factory;
    - `translations`: a KDE catalogue and Qt's own `qtbase` catalogue load for `de`;
    - `qml-aot`: `smoke/qml/Compiled.qml`, compiled ahead of time to C++ with typed bindings by
      `qmlcachegen` from `qt-tools-rest` (Task 16b), loads, and a typed binding of it evaluates
      to its expected value from the compiled code, on every variant;
    - `plugins`: the statically linked plugin list contains every key spec §5.5 names, and
      `QPluginLoader::staticInstances()` holds KDE's Qt plugins. These are:
      - Linux: `wayland`, `offscreen`, `xdgdesktopportal`, `kde` (the plasma-integration theme),
        `adwaita`, `bradient`, `xdg-shell` and `ibus`; `KdePlatformThemePlugin` and
        `KWaylandPlugin` (KWindowSystem's Wayland back end);
      - macOS: `cocoa`;
      - Windows: `windows`;
      - every platform: `StylePlugin` (Breeze), `KirigamiPlasmaFactory` and `KIconEnginePlugin`.
  - `bun src/smoke.ts --variant <id> --platform-dir <dir>`:
    1. unpacks every layer of `layersOfVariant(v)` into `<dir>`, which is not the path it was
       built at;
    2. builds `smoke/` with cargo against it;
    3. runs the binary checks: `neededLibraries` against `smoke/expect/needs-linux-<arch>.txt` on
       Linux; on macOS every needed library under `/System/Library/` or `/usr/lib/`, on Windows
       every needed DLL an API set or a file of System32, and on both none that the layers hold;
       `checkHardening`, and no symbol matching `/^(xcb_|X[A-Z][a-z]|Xkb[A-Z])/` in `llvm-nm`'s
       output;
    4. runs `checkLlvm` (Task 12) on the smoke program's rustc against the toolchain layer's
       LLVM, on macOS and Linux;
    5. runs `smoke all`, under the sanitizers for ASan variants, which shows that a program
       linking no libFuzzer links and runs against the layers' `-fsanitize=fuzzer-no-link` objects;
    6. on ASan variants, also links the program with cargo-fuzz's coverage flags, as cargo-fuzz
       sets them, against the layers' `-fsanitize=fuzzer-no-link` objects (Task 16b).

    On `windows-arm64`, the `media` check runs FFmpeg's arm64 assembly under CFG; its pass is the
    run-time evidence the `docs/REGISTER.md` row on that assembly waits for, and the row says so.

- [ ] **Step 1: Write the failing tests** in `test/smoke.test.ts`, for the pure parts of
  `src/smoke.ts`:
  - `parseSmokeOutput("ok window\nFAIL pdf: blank\n")` returns one pass and one failure, the
    failure naming `pdf` and `blank`;
  - `x11Symbols(["xcb_connect", "XOpenDisplay", "QXcbWindow", "xkb_keymap_new",
    "XML_ParserCreate"])` returns `["xcb_connect", "XOpenDisplay"]`. expat's `XML_*` symbols,
    which every Linux variant links, must not match.
- [ ] **Step 2: Run `bun test test/smoke.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement `src/smoke.ts`.**
- [ ] **Step 4: Implement the smoke program.** It links the way Task 2 found works
  (`docs/SPIKES.md`, item 1); cxx-qt's `link_qt_object_files` reaches none of the plugins and is
  left off.
  - `smoke/probe/` finds Qt and the KDE packages (on Linux through
    `cmake/find-installed.cmake`), links one target, `linkset`, to them, and imports the plugins
    through `qt_add_executable`'s finaliser (`qt_import_plugins`, `qt_import_qml_plugins`), with
    `imports/imports.qml` naming the style's own QML imports for qmlimportscanner. It adds
    `Compiled.qml` to a QML module with `qt_add_qml_module`, so qmlcachegen generates C++ for
    it, and those sources reach the link line through the file API like the others.
  - `build.rs` reads the platform's qmake (`QMAKE` set by `src/smoke.ts`), configures the probe
    with the platform's CMake, and reads `linkset` through CMake's file API (`codemodel-v2`). In
    CMake's order it emits as `cargo::rustc-link-arg` every link fragment and every object source
    (the `_init` objects of Qt's non-QML plugins are sources, not fragments: without them the
    archive links but its initialiser never runs), and gives the include directories,
    definitions and interface C++ sources (KConfigGui's `kconfigguistaticinitializer.cpp`) to the
    `cc` build. Its file-API reader has a unit test against `smoke/fixtures/fileapi/`.
  - `smoke/cpp/app.cpp` names KDE's Qt plugins with `Q_IMPORT_PLUGIN`: `StylePlugin`,
    `KirigamiPlasmaFactory`, `KIconEnginePlugin`, and on Linux `KdePlatformThemePlugin` and
    `KWaylandPlugin` (Task 18); the probe links `KF6::KIconEnginePlugin` and, on Linux,
    `KF6::WindowSystemKWaylandPlugin`. It calls `KIconTheme::initTheme()` before
    creating the application, links `KF6::IconThemes` itself, and flushes `stdout` before control
    returns to Rust (on Windows, Rust's `exit` does not flush the C runtime's buffer).
  - Linux links with the platform's clang and lld, and macOS with ld64 through the toolchain
    layer's `libLTO.dylib`. On both, `RUSTFLAGS` come from `flags.json`'s `rustflags`, which give
    cross-language ThinLTO in release variants (`-Clinker-plugin-lto`) and on Linux name libc++
    on the Rust link line; `CXXSTDLIB` is empty, from `flags.json`'s `env`.
  - Windows: `RUSTFLAGS` from `flags.json` carry `-Ctarget-feature=+crt-static` and the two `ucrt`
    link arguments (`WINDOWS_CRT`); Cargo gets MSVC's `link.exe` by full path
    (`CARGO_TARGET_<TRIPLE>_LINKER`), since Git's bash puts its own `link.exe` first on `PATH`;
    offscreen runs set `QT_QPA_FONTDIR=C:/Windows/Fonts`, or text renders as boxes.
- [ ] **Step 5: Write `smoke.yml`.** One job per variant, running on its platform's runner, in
  the container on Linux. The image is written with its digest, as in `layer.yml` (Task 14),
  which `test/workflows.test.ts` checks; the job runs `apt-get upgrade` before installing. On Linux the job installs, by name, every `[[apt]]` entry whose `jobs`
  hold `"smoke"`: the development files the link needs (`libc6-dev`, `libgcc-13-dev`,
  `pkg-config`, and the `-dev` packages of every library in `needs-linux-*.txt`: GLib,
  libmount, libva, libdrm, libpulse, EGL and GL, libwayland), and the run-time packages and test
  tools. It records the versions installed with `dpkg-query` in its log and result.
- [ ] **Step 6: Run the tests again.** Expected: PASS. Then run `smoke.yml` on all fifteen
  variants: every check prints `ok`.
- [ ] **Step 7: Commit.** Commit `smoke: prove every variant links and runs the way zganda will`.

### Task 21: Headless checks of the Linux desktop integration

**Files:**
- Create: `smoke/src/desktop.rs`, `smoke/cpp/desktop.cpp`, `smoke/cpp/desktop.h`,
  `smoke/cpp/support.h` (what `app.cpp` and `desktop.cpp` share)
- Create: `smoke/desktop/mock_portal.py`: a python-dbusmock template for
  `org.freedesktop.portal.Desktop`, with `Settings` (`ReadAll`, `Read`, `ReadOne`, and
  `SettingChanged`, emitted by the mock interface's `ChangeSetting`) and `FileChooser` (`OpenFile`,
  which python-dbusmock records and which answers on its `Request` object). It is run with
  `python3 -I`.
- Create: `smoke/desktop/fonts.conf`
- Create: `src/desktop.ts`, `src/desktop-session.ts`, `src/desktop-checks.ts`,
  `test/desktop.test.ts`
- Modify: `smoke/cpp/app.cpp` (the platform theme default below), `smoke/probe/CMakeLists.txt`,
  `.github/workflows/smoke.yml`, spec §5.5 and §5.8, `docs/CONSUMING.md`

**The platform theme.** Unless the user has set `QT_QPA_PLATFORMTHEME`, the program, as zganda
does, sets nothing when `XDG_CURRENT_DESKTOP` names `KDE`, and keeps Plasma's own integration:
plasma-integration's theme, the colour scheme from `kdeglobals`, KIO's file dialog in the process,
and no `PLASMA_INTEGRATION_USE_PORTAL`. On every other desktop it sets
`QT_QPA_PLATFORMTHEME=xdgdesktopportal` before it creates its application. Left to itself, Qt
6.12 picks its GNOME theme on GNOME, which sends no file dialog to the portal, and its generic
theme elsewhere (developer's ruling, 2026-12-16).

**Interfaces:**
- Consumes: the smoke binary (Task 20).
- Produces: `smoke desktop-<check>`, each run in a program of its own (`all` leaves them out), for
  these checks:
  - `desktop-map`: the window maps under the compositor;
  - `desktop-dark`, on every desktop but `KDE`: the mock portal's `color-scheme` set to 1 makes
    `QGuiApplication::styleHints()->colorScheme()` `Dark`, and a later `SettingChanged` to 2
    makes it `Light`;
  - `desktop-file-dialog`, on every desktop but `KDE`: a QML `FileDialog` opened by the program
    reaches the mock portal's `OpenFile`. Qt's portal theme hands a dialog to the portal only
    once its asynchronous request for the FileChooser `version` has been answered, so before it
    opens the dialog the check runs the event loop, within the usual bound, until the theme's
    `createPlatformDialogHelper(FileDialog)` makes a `QXdgDesktopPortalFileDialog`;
  - `desktop-theme`: prints `QGuiApplicationPrivate::platformTheme()->name()`, the plugin key
    Qt's theme factory gives a theme it creates; a theme Qt builds in has no name and fails;
  - `desktop-decoration`: prints the decoration plugin qtwayland loaded, or `none` when the
    compositor draws server-side decorations;
  - `desktop-fonts`: `QFontDatabase::families()` contains `DejaVu Sans` (installed in the
    container from `fonts-dejavu-core`), and `QFontInfo` of the alias `zganda-test-alias` (from
    `smoke/desktop/fonts.conf`, placed under a temporary `XDG_CONFIG_HOME`) is `DejaVu Serif`.
    fontconfig gives an unknown family the default sans-serif face, DejaVu Sans in the container,
    so only an alias to another face shows that the user's file was read;
  - `desktop-activation`: `KWindowSystem::isPlatformWayland()` is true, and the activation
    token `KWaylandExtras::xdgActivationToken()` requests arrives, its reading `token` or `empty`;
    under sway, which offers `xdg-activation-v1`, the reading must be `token`, which only
    KWindowSystem's Wayland back end (the static plugin Task 18 ported) gives. The `plugins`
    check shows that the back end is linked.
    Weston 13 offers neither `xdg-activation-v1` nor `xdg-decoration`.

  `expectedDesktop(desktop: string, compositor: "weston" | "sway"): { theme: string; decoration: string }`
  in `src/desktop.ts` encodes spec §5.5's table:

  | `XDG_CURRENT_DESKTOP` | Theme | Decoration under weston (no `xdg-decoration`) | Decoration under sway |
  | --- | --- | --- | --- |
  | `KDE` | `kde` | `bradient` | `none` |
  | `GNOME` | `xdgdesktopportal` | `adwaita` | `none` |
  | `COSMIC` | `xdgdesktopportal` | `bradient` | `none` |
  | `sway` | `xdgdesktopportal` | `bradient` | `none` |

  Ubuntu 24.04's weston 13 offers no `xdg-decoration`: libweston-13 names no
  `zxdg_decoration_manager_v1`, while sway's wlroots does.

- [ ] **Step 1: Write the failing tests** for `expectedDesktop`. They cover all eight cells of the
  table, and an unknown desktop name expects `xdgdesktopportal` and `bradient` under weston. They
  also cover which checks run under `KDE`, and how a check's readings are read.
- [ ] **Step 2: Run `bun test test/desktop.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement `src/desktop.ts`.** For each desktop name and each compositor, it:
  1. starts `dbus-run-session`;
  2. starts the mock portal, and waits until it answers on the session bus;
  3. starts the compositor headless, and waits for its socket:
     - `weston --backend=headless --socket=zganda-0`, or
     - `sway` with `WLR_BACKENDS=headless WLR_RENDERER=pixman`;
  4. runs each `desktop-*` check of the desktop with `WAYLAND_DISPLAY` set, each bounded in time;
  5. compares the theme and decoration with `expectedDesktop`, and the activation reading under
     sway with `token`.
- [ ] **Step 4: Implement `smoke/src/desktop.rs`.**
- [ ] **Step 5: Add a Linux-only step to `smoke.yml`.** It runs on every Linux variant. Weston,
  sway, dbus-daemon, python3-dbusmock and fonts-dejavu-core are installed in the container with
  the smoke job's other `[[apt]]` packages (the test tools approved in Task 3, whose `jobs` hold
  `"smoke"` in `pins/environment.toml`), by name, and that step records the versions installed with
  `dpkg-query` in the job's log and result. The new step runs `bun src/desktop.ts run`.
- [ ] **Step 6: Run the tests again.** Expected: PASS. Then run the Linux smoke jobs: every
  `desktop-*` check prints `ok` for every desktop and compositor.
- [ ] **Step 7: Commit.** Commit `smoke: check the Linux desktop integration headless`.
- [ ] **Step 8: Open pull request 3.** Ask for review, and do not merge it.

---

## Milestone 4: SBOMs, publishing and the nightly (pull request 4)

### Task 22: The SBOM model and both formats

**Files:**
- Create: `src/sbom/model.ts`, `src/sbom/cyclonedx.ts`, `src/sbom/spdx.ts`, `src/sbom/cisa.ts`
- Create: `test/sbom.test.ts`
- Create: `docs/SBOM.md`, which holds the mapping table of CISA's 2026 elements to fields in
  each format, read from CISA's published document (rule 8)
- Modify: `pins/environment.toml`: `[[schema]]` entries for the SPDX 3.0.1 JSON-LD context, JSON
  schema and model (`spdx-model.ttl`, which holds the SHACL shapes), the three files
  spdx3-validate reads. There is no entry for the CycloneDX 1.7 schema: CycloneDX CLI has its
  schemas built in and takes no schema file
- Modify: `justfile`: a `schemas` recipe that fetches each `[[schema]]` into `schemas/` and
  verifies its sha256; `test` depends on it
- Modify: `.gitignore`: `schemas/`, which is fetched, never committed
- Modify: `mise.toml`: the two validators the developer chose in Task 3, CycloneDX CLI
  (`github:CycloneDX/cyclonedx-cli`, 0.33.1, which publishes binaries for all five platforms)
  and spdx3-validate (`pipx:spdx3-validate`, 0.0.7, which also runs SPDX's SHACL shapes)

**Interfaces:**
- Consumes: `LayerRecord` (Task 10); `Component`, `readEnvironment` (Task 6); `APT_KEY_PREFIX`,
  `MSVC_KEYS`, `ENVIRONMENT_KEYS`, `MISE_KEY_PREFIX`, `TOOL_KEY_PREFIX`, `TOOL_SHA256_SUFFIX`
  (Task 8, from `src/identity.ts`): the SBOM reads a record's `environment` by these names,
  never by literal strings.
- Produces:

```ts
export interface SbomComponent {
  ref: string;  // "<layer>/<name>@<version>": qtbase is in both `qt-tools-base` and `qt-base`
  name: string; version: string; producer: string; license: string; purl: string;
  cpe?: string; sha256: string; kind: "library" | "data" | "tool"; layer: LayerName;
  patches: Patch[]; options: string[]; omitted: string[];
}
export interface SbomModel {
  subject: { name: "zganda-platform"; variant: string; version: string; digest?: string };
  author: string; producer: string; timestamp: string; tool: { name: string; version: string };
  generationContext: "build"; components: SbomComponent[]; relationships: [string, string][];
}
export function modelFrom(records: LayerRecord[], pins: Component[],
  meta: { variant: string; version: string; timestamp: string }): SbomModel;
export function toCycloneDx(m: SbomModel): object;   // specVersion "1.7"
export function toSpdx(m: SbomModel): object;        // SPDX 3.0.1 JSON-LD
export function cisaGaps(doc: object, format: "cyclonedx" | "spdx"): string[];
export function disagreements(cdx: object, spdx: object): string[];
```

  The CLI is `bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>`. It writes
  `sbom.cdx.json` and `sbom.spdx.json`, and fails if `cisaGaps` or `disagreements` is non-empty,
  or if either document fails its validator: `cyclonedx validate` against CycloneDX 1.7 for the
  first, `spdx3-validate` for the second, each run as a process with the fetched schemas.

  The packages a Linux layer installed with apt carry no version in the pins (Task 6); the
  installed versions of their whole dependency closure, the packages apt pulled in included, are
  in each record's `environment` under `APT_KEY_PREFIX` (Task 8). The
  SBOM records them as the build environment: in CycloneDX's `formulation`, as each package's
  `pkg:deb/ubuntu/<name>@<version>?arch=<arch>&distro=ubuntu-24.04` purl, and in SPDX on the
  build element. They are not components of the platform: none is packed into a layer.

- [ ] **Step 1: Write the failing tests.** Use a fixture of two layer records and their pins.
  - `modelFrom` gives one component per pin used. Its `timestamp` is the one given, and the
    kind comes from the layer's `scope` in `LAYERS`: a platform-scope layer's components
    (the toolchain and the host's Qt) are `kind: "tool"`, a layer of every platform's are
    `"data"`, and the rest are `"library"`. On Linux the LLVM runtimes the toolchain layer builds
    and every program links statically (libc++, libc++abi, libunwind, compiler-rt builtins) are a
    `library` component of their own. qtbase appears twice, as `qt-tools-base/qtbase@6.12.1` and
    `qt-base/qtbase@6.12.1` (the ref uses the layer's name), and every `ref` is unique.
  - `toCycloneDx` has:
    - `specVersion: "1.7"`;
    - per component `pedigree.patches`, each with `diff.url` naming the patch file and a
      `properties` entry holding its sha256 (a patch has no hash field in CycloneDX 1.7);
    - the document's `formulation`, which holds each component's options and flags and refers
      to the component by its `bom-ref`, and for a Windows record the MSVC toolset, Windows SDK
      and compiler full version from the record's `environment` (`msvc_toolset`, `windows_sdk`,
      `msvc_full_version`, the keys of `MSVC_KEYS`, Task 8), and for a Linux record every
      `apt:` entry of its `environment` as a `pkg:deb` purl with its installed version;
    - for FFmpeg, `vulnerabilities` entries of VEX state `not_affected` with justification
      `code_not_present`, one per `omitted` entry;
    - for FFmpeg, the decoders, demuxers and parsers its options enable, read from the `media`
      layer record, as a property, in SPDX too: `QMediaFormat` lists nothing with a decode-only
      FFmpeg, so consumers read this list (spec §5.4).
  - `toSpdx` has the same component names, versions, hashes, licences and purls.
    `disagreements(cdx, spdx)` is `[]`.
  - `cisaGaps` is `[]` for both documents. Removing a component's hash from either makes it name
    `component hash` and the component, and the same goes for each element in `docs/SBOM.md`'s
    table, one generated case per element.
  - Both documents pass `cyclonedx validate` and `spdx3-validate` against `schemas/`; a document
    with one required field removed fails each.
- [ ] **Step 2: Run `bun test test/sbom.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement the model, both writers and the checks.** Confirm the places of
  `formulation`, `pedigree.patches` and `properties` against the CycloneDX 1.7 schema before
  relying on them (rule 8).
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `sbom: write CycloneDX 1.7 and SPDX 3.0 from one model`.

### Task 23: Publishing to GHCR and verifying attestations

**Files:**
- Create: `src/oci.ts`, `test/oci.test.ts`, `docs/OCI.md` (the media types, tags and annotations)
- Uses `gh` from `mise.toml` (added by Task 12), for `gh attestation verify`

**Interfaces:**
- Consumes: the layer archives and records; the SBOM files (Task 22); `layersOfVariant`
  (Task 8).
- Produces:

```ts
export const REPO = "ghcr.io/jmap-world/zganda-platform";
export const MEDIA = {
  layerArtifact: "application/vnd.zganda.platform.layer.v1",
  layerBlob: "application/vnd.zganda.platform.layer.v1.tar+gzip",
  record: "application/vnd.zganda.platform.record.v1+json",
  variantIndex: "application/vnd.zganda.platform.variant.v1",
  cyclonedx: "application/vnd.cyclonedx+json",
  spdx: "application/spdx+json",
  reproStatus: "application/vnd.zganda.platform.repro-status.v1+json",
  nightlyStatus: "application/vnd.zganda.platform.nightly-status.v1+json",
} as const;
export const IDENTITY_ANNOTATION = "dev.zganda.platform.identity";
export function layerTag(layer: LayerName, key: string, identity: string): string;
  // "layer-<layer>-<key>-<identity[0..32]>"; the full identity is in IDENTITY_ANNOTATION
export function variantIndex(variant: string, layers: { digest: string; size: number; layer: LayerName }[],
  annotations: Record<string, string>): object;  // OCI image index JSON
export function pushLayer(upload: { archive: string; record: string; tag: string; identity: string },
  registry?: Registry): Promise<string>;
  // digest, via oras; the artefact carries IDENTITY_ANNOTATION = identity. One object, not four
  // parameters: Oxlint's max-params allows three
export function publishedIdentities(deps?: { verify?: (ref: string) => Promise<void>; registry?: Registry;
  wanted?: Map<string, string> }):  // wanted: "<layer>@<key>" → identity; only those tags are verified
  Promise<Set<string>>;  // "<layer>@<key>#<identity>" of verified layers, the identity read from IDENTITY_ANNOTATION
// Also: datedTag(variant, created /* RFC 3339 */, runId), pushIndex(index, tag), moveTag(digest, tag),
// attach({ subject, path, mediaType }), and the Registry type (GHCR, or an OCI layout in tests)
export function verifyAttestation(ref: string): Promise<void>; // gh attestation verify --signer-workflow
```

  A variant index lists every layer of `layersOfVariant`: `toolchain`, `qt-tools-base`, `qt-tools-rest`,
  `fonts`, and on Linux `dictionaries`, included.

  Each variant index carries these annotations:
  - `org.opencontainers.image.created`;
  - `org.opencontainers.image.revision`;
  - `org.opencontainers.image.source`;
  - `dev.zganda.platform.variant`.

  The tags:
  - `<variant>`, moved by the nightly;
  - `<variant>-<YYYYMMDD>-<run id>`, which is never moved.

  SBOMs and the record are attached as referrers with `oras attach`. Nothing is ever deleted.

  `pushLayer` publishes only a layer built by a planned run that passed its host checks
  (`--identity`, Task 14): its `LayerRecord` carries a marker saying so, which `pushLayer`
  requires, or it accepts only archives from a `build.yml` run's artifacts. A hand-built layer is
  never published.

- [ ] **Step 1: Write the failing tests.**
  - `layerTag("qt-base", "linux-x64-release-x86-64-v3", "ab"*32)` equals
    `layer-qt-base-linux-x64-release-x86-64-v3-abababab…` (32 hex characters).
  - `variantIndex` gives `schemaVersion: 2` and `mediaType:
    "application/vnd.oci.image.index.v1+json"`, with `artifactType` equal to
    `MEDIA.variantIndex`, the manifests in layer build order, and the four annotations.
  - `publishedIdentities` counts a tag only when verification passes. Inject through
    `deps.verify` a stub that fails for one tag, and that tag is absent from the result: an
    unverified layer is never reused (anti-goal 1).
  - `publishedIdentities` returns the full 64-character identity from `IDENTITY_ANNOTATION`, not
    the 32 characters of the tag.
- [ ] **Step 2: Run `bun test test/oci.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.** `verifyAttestation` runs `gh attestation verify oci://<ref>
  --repo jmap-world/zganda-platform --signer-workflow
  jmap-world/zganda-platform/.github/workflows/nightly.yml --source-ref refs/heads/main
  --deny-self-hosted-runners`, the same command
  zganda's `just platform` will run. The signer is `nightly.yml` because Task 24 pushes and
  attests in a job that `nightly.yml` itself defines, not in a reusable workflow. `docs/OCI.md`
  lists every media type, `repro-status` and `nightly-status` included.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `publish: push layers and variant indexes to GHCR as OCI artefacts`.

### Task 24: The nightly, bump, weekly cold and stall workflows

**Files:**
- Create: `.github/workflows/nightly.yml`, `.github/workflows/cold.yml`,
  `.github/workflows/stall.yml`
- Modify: `.github/workflows/build.yml`: build on `pull_request`, push nothing
- Modify: `.github/workflows/layer.yml` and `.github/workflows/smoke.yml`: pull the layers that
  are not built in this run from GHCR
- Create: `src/publish.ts`, `src/compare.ts`
- Create: `test/publish.test.ts`, `test/compare.test.ts`

**Interfaces:**
- Consumes: `plan(identities, published, { blocked, container })` (Task 14), `BlockedPlatform`,
  `readBlocked` (Task 14), `publishedIdentities`,
  `pushLayer`, `variantIndex`, `verifyAttestation`, `MEDIA` (Task 23), the SBOM CLI (Task 22),
  and the smoke workflow (Task 20).
- Produces:

```ts
export interface VariantResult {
  variant: string; built: boolean; smoke: boolean; sbom: boolean; attested: boolean;
  layers: string[];  // the layer digests its index would list, in order
}
export function decidePublish(results: VariantResult[], blocked: BlockedPlatform[], reproHold: boolean,
  current: Map<string, string[]>):  // variant → layer digests of its current index
  { publish: string[]; hold: string[]; unchanged: string[]; reason: string };
export function compareArchives(published: string, rebuilt: string): Promise<string[]>;  // differing paths
```

  A variant whose `layers` equal its current index's is `unchanged`: no index is pushed for it,
  so an unchanged night publishes no new digest and zganda's Renovate opens no empty bump.

  Two status records live in GHCR, each under its own tag and media type (`MEDIA.reproStatus`,
  `MEDIA.nightlyStatus`):
  - `repro-status`: `{ state: "clear" | "hold", run: string, differing: { layer, key, paths[] }[] }`,
    which `cold.yml` pushes and `nightly.yml` reads;
  - `nightly-status`: `{ state: "published" | "unchanged" | "held", run: string, at: string,
    reason: string }`, which every nightly pushes and `stall.yml` reads.

- [ ] **Step 1: Write the failing tests for `decidePublish`** (Review Focus 2).
  - Every variant built, smoked, with its SBOM written and attested, and with `layers` that
    differ from `current`: all fifteen are published and none held.
  - One variant of `linux-arm64` fails its smoke test: nothing is published, all are held, and
    the reason names the variant.
  - `windows-arm64` is blocked and its variants are absent from `results`: the other thirteen
    are published, and the reason names the blocked platform and its component.
  - A blocked platform plus a failure elsewhere: nothing is published.
  - `reproHold` is true: nothing is published, and the reason says so.
  - One variant's `sbom` is false: nothing is published, and the reason names the variant.
  - One variant's `attested` is false: nothing is published, and the reason names the variant.
  - Every variant built and smoked, with `layers` equal to `current`: `publish` and `hold` are
    empty, all fifteen are `unchanged`, and the reason says nothing changed; the nightly treats
    this as success.
- [ ] **Step 2: Write the failing tests for `compareArchives`.**
  - Two identical archives give `[]`.
  - Archives that differ in one file's bytes give that path.
  - A file present in only one archive gives that path.
- [ ] **Step 3: Run `bun test test/publish.test.ts test/compare.test.ts`.** Expected: FAIL.
- [ ] **Step 4: Implement `src/publish.ts` and `src/compare.ts`.**
- [ ] **Step 5: Write `nightly.yml`.**
  - It runs on a schedule at 05:17 UTC, after Renovate's run, and on `workflow_dispatch`.
  - The `plan` job uses `publishedIdentities()`.
  - The `build.yml` chain is called as a reusable workflow.
  - On `main`, a `push-layers` job defined in `nightly.yml` itself, not in a reusable workflow,
    runs after the `build.yml` call, as a matrix over the entries with `build: true`. For each it:
    - pushes the layer with `pushLayer`;
    - attests it with `actions/attest-build-provenance` (`subject-digest`,
      `push-to-registry: true`);
    - verifies the attestation with `verifyAttestation`.

    The job lives in `nightly.yml` because a Sigstore certificate names the workflow file that
    defines the job, and consumers verify against `nightly.yml`.
  - Layers are pushed before the smoke test. That is safe: only the `<variant>` tags make a set
    current. Layers of a failed nightly stay in GHCR, as nothing is ever deleted (spec §5.7).
  - Then `smoke.yml` runs for every variant, and the SBOM CLI for every variant, with
    `actions/attest-sbom`.
  - A `publish` job runs `decidePublish`. It pushes each changed variant index under its dated
    tag, attests and verifies it, and only then moves the `<variant>` tags.
  - Last, it pushes `nightly-status` with the outcome, also when nothing changed.
  - When listing or reading GHCR fails, the nightly's failure message states the precondition:
    the GHCR package exists and the job is logged in to `ghcr.io`.
  - Permissions are granted per job: `packages: write`, `id-token: write` and
    `attestations: write` only where pushing and attesting happen.
  - In `layer.yml` (both of its jobs, which share one step list) and `smoke.yml`, a layer in
    `below` (or in the variant) with `build: false` is pulled from GHCR with oras, after `verifyAttestation` passes on it, instead of from this run's
    artifacts.
  - Check: after the first nightly, `verifyAttestation` passes on the first layer it published.
- [ ] **Step 6: Change `build.yml` for pull requests.** On `pull_request`, it builds and
  smoke-tests the changed layers on all five platforms. It reuses published layers and pushes
  nothing. Builder's call: pushing from pull requests would save one rebuild per bump, but it
  would attest layers from a workflow other than `nightly.yml`.
- [ ] **Step 7: Write `cold.yml`.**
  - It runs weekly on Sunday at 01:17 UTC, and on `workflow_dispatch`.
  - It plans with `published = ∅` and builds every layer.
  - It compares each archive with the published one of the same identity using
    `compareArchives`.
  - It pushes `repro-status` as `hold` (with the differing paths) or `clear`.
  - The job summary lists the differences.
  - A hold blocks the nightly until a later cold run is clear (spec §5.6). The first run answers
    spec §9 item 7; record what broke in `docs/SPIKES.md`. `docs/REGISTER.md` already records one
    expected difference, the time stamps of armasm64's objects in the `windows-arm64` media
    layer; bring how it is handled to the developer.
- [ ] **Step 8: Write `stall.yml`.** In the manner of zganda's `stall.yml`, it fails and writes a
  summary when:
  - `nightly-status` is older than 36 hours, or is `held` (the `<variant>` tags do not move on a
    night when nothing changed, so their age says nothing);
  - `repro-status` is `hold`;
  - `blocked.toml` lists a platform.
- [ ] **Step 9: Run `mise exec -- just ci`.** Expected: PASS.
- [ ] **Step 10: Commit.** Commit `ci: publish nightly, all or nothing, and rebuild cold every week`.

### Task 25: Renovate, documentation and the hand-over to zganda

**Files:**
- Create: `.github/workflows/renovate.yml`, mirroring zganda's `.github/workflows/renovate.yml`:
  - self-hosted Renovate, on a schedule at 04:17 UTC (before the nightly), after every push to
    `main`, on edits of the dependency dashboard by a user, and on `workflow_dispatch`;
  - the job runs in the environment `renovate` (`deployment: false`), which deploys from `main`
    only, with `permissions: {}`;
  - the app token comes from `actions/create-github-app-token` with
    `client-id: ${{ vars.RENOVATE_APP_CLIENT_ID }}` and
    `private-key: ${{ secrets.RENOVATE_APP_PRIVATE_KEY }}`, narrowed to this repository and to the
    permissions Renovate uses;
  - `RENOVATE_PLATFORM_COMMIT: enabled`, so the app's commits are signed;
  - the automerge kill switch: `RENOVATE_FORCE` is `''` while the repository variable
    `PLATFORM_AUTOMERGE` is `enabled`, and `{"automerge":false}` otherwise, so it fails closed;
  - `RENOVATE_ALLOWED_COMMANDS: '["^bun src/build-tools-pin\\.ts$", "^bun src/pin-sums\\.ts pins$"]'`,
    the two commands `postUpgradeTasks` may run: the first fills `[msvc]` after its version
    moves, the second fills every empty checksum. This is a self-hosted global option, so it is
    set here and never in `renovate.json`.
- Modify: `renovate.json`: the `ubuntu:24.04` digest moved through the `docker` datasource; Renovate
  merges its own pull requests through the API with a squash, with GitHub's own auto-merge off,
  as zganda's `renovate.json` does.
- Modify: `pins/environment.toml`: markers for the pins Task 6 left without one, as the
  developer answers.
- Modify: `README.md`; create `docs/ARCHITECTURE.md`; complete `docs/CONSUMING.md`, whose
  variants section Task 16b wrote.

**Interfaces:**
- Produces: `docs/CONSUMING.md`, the contract zganda's adoption stage builds on. It covers:
  - the variant ids;
  - the tag and digest scheme;
  - the `gh attestation verify` command, which zganda's `just platform` runs with the same flags
    as `verifyAttestation`: `--repo jmap-world/zganda-platform`, `--signer-workflow
    jmap-world/zganda-platform/.github/workflows/nightly.yml`, `--source-ref refs/heads/main` and
    `--deny-self-hosted-runners`, so that an attestation made by `nightly.yml` run from another
    branch, or on a self-hosted runner, is refused;
  - the prefix layout after unpacking;
  - `toolchain/toolchain.json`'s fields, and `share/zganda-platform/flags.json`'s (Task 13),
    with the placeholders their recorded flags use (`{prefix}`, `{build}`, `{sdk}`) and what
    each stands for;
  - the variants section of Task 16b, checked still true: each kind's purpose, the release
    rule, the CPUs RCpc excludes, the platforms with Qt's QML JIT, how an application compiles
    its QML ahead of time as the smoke program does, `UBSAN_OPTIONS=halt_on_error=1` for
    fuzzers, and the consumer guidance (no per-library `-O3`, since the ThinLTO final link
    decides; the system allocator, tuned with glibc's `M_ARENA_MAX` and `malloc_trim` and the
    Windows Segment Heap, with mimalloc v3 in secure mode as the fallback and the system
    allocator under ASan; PGO at the application's final link, MSVC PGO first, then AutoFDO or
    BOLT);
  - how a program links, as the smoke program does (Task 20): the CMake probe read through the
    file API, the `Q_IMPORT_PLUGIN` list with the exported targets and class names of KDE's Qt
    plugins, `KIconTheme::initTheme()`, libc++ on the Rust link line on Linux, and on Windows
    `WINDOWS_CRT` and MSVC's `link.exe` by full path;
  - the check zganda's Windows build performs: release variants carry `/GL` objects, which link
    only with the compiler that made them, so before building it compares its runner's
    `_MSC_FULL_VER` with `toolchain.json`'s `msvc_full_version` and stops, naming both, when they
    differ; the nightly after a runner image update rebuilds the Windows layers, and the next
    platform bump makes the two equal again;
  - that `QMediaFormat` lists nothing with the decode-only FFmpeg, and that the decoders are the
    ones FFmpeg's options in the `media` layer record enable;
  - the environment variables a consumer sets: `QMAKE`, `CC`, `CXX`, `AR`, `CFLAGS`,
    `CXXFLAGS`, `RUSTFLAGS` for cross-language LTO, `PKG_CONFIG_PATH` and
    `MACOSX_DEPLOYMENT_TARGET`, each read from `flags.json` and `toolchain.json` rather than
    written out;
  - how a consumer runs `checkLlvm` against its own rustc;
  - the shared system libraries a Linux binary needs at run time, as `smoke/expect/needs-*.txt`
    lists them (glibc, EGL and GL, libwayland, GLib, libmount and libblkid, libva, libva-drm,
    libdrm, libpulse), and the ones loaded only when present (OpenSSL, PipeWire), so that
    packaging names their packages.

- [ ] **Step 1: Write `renovate.yml`.** It cannot run yet: the `renovate` environment deploys
  from `main` only, so its first run waits for Step 6.
- [ ] **Step 2: Ask about the pins with no Renovate marker.** For each pin in
  `pins/environment.toml` that Task 6 left without one (for example the Xcode version, if
  Renovate has no datasource for it), ask the developer, one question at a time, how it moves.
  The Windows SDK is not pinned (Global Constraints), and neither are the `[[apt]]` packages: they carry no version, so Renovate has nothing to move for them, and the
  probe job's resolved versions in each Linux layer's identity (Task 8) rebuild a layer whose
  packages changed. Write the answer into the pin's comment or marker. No pin is left silently
  manual.
- [ ] **Step 3: Write the documentation.** It states the current design and cites `pins/` and
  `src/` rather than repeating values (P6). `docs/ARCHITECTURE.md` says that the Linux build
  step keeps the network, because the container refuses `unshare` (`docs/SPIKES.md`, Task 14).
  It names the open tolerances that wait on upstream and are checked again when their pin or
  the pinned MSVC moves: Qt built without precompiled headers on Windows
  ([issue #2](https://github.com/jmap-world/zganda-platform/issues/2)), and FFmpeg's and dav1d's
  x64 assembly without IBT ([issue #3](https://github.com/jmap-world/zganda-platform/issues/3)).
- [ ] **Step 4: Run `mise exec -- just ci`.** Expected: PASS.
- [ ] **Step 5: Commit.** Commit `docs: describe the platform and how zganda consumes it`.
- [ ] **Step 6: Open pull request 4.** Ask for review, and do not merge it. Once the developer
  merges it:
  - dispatch `nightly.yml`;
  - dispatch `renovate.yml` from `main`. Confirm that it opens a pull request for a pin that is
    behind, with `pin-sums` having filled the checksum, and that the pull request builds through
    `build.yml`;
  - ask the developer to set the repository variable `PLATFORM_AUTOMERGE` to `enabled` when they
    want Renovate to merge. Until then Renovate opens pull requests and merges none. If the
    branch rules of `main` refuse the app's merge, ask the developer how they want them to admit
    it.

  When every variant is published, tell the developer that the adoption stage (spec §5.10) can be
  specified. Its SPEC and PLAN are written in the zganda repository, when the stage in progress
  there has closed.

  This step continues in [`2026-12-17-ci-split.md`](2026-12-17-ci-split.md) as Task 37.

---

## After Milestone 4

### Task 26: The Renovate rehearsal

This task continues in [`2026-12-17-ci-split.md`](2026-12-17-ci-split.md) as Task 38.

Once pull request 4 has merged and Renovate runs from `main`, every pin is moved through Renovate
once, on purpose, so that each manager, datasource and post-upgrade step is seen working before
the platform depends on it.

**Files:**
- Modify: `pins/*.toml`, `mise.toml`, the workflows' action commits and container digest,
  `smoke/Cargo.lock`: each pin one version back, in one pull request
- Modify: `renovate.json`, `pins/`, `src/pin-sums.ts` and whatever else a teething issue needs

- [ ] **Step 1: Move every pin one version back.** In one pull request for the developer to
  approve: every pin in `pins/`, every tool in `mise.toml`, every action commit, the container
  digest (in `pins/` and the workflows together) and the smoke program's crates. Checksums move
  with their versions. Commit `pins: move every pin back one version for a Renovate rehearsal`.
- [ ] **Step 2: Watch Renovate bring each one back.** Dispatch `renovate.yml`. For each pin,
  Renovate opens a pull request, `pin-sums` fills its checksum, and `build.yml` builds and
  smoke-tests the layers it changes. Fix every issue found, at its source: managers,
  datasources, the post-upgrade task, checksums, builds. Look in particular at:
  - expat, whose download address on SourceForge may lag its GitHub release;
  - the `github-release-numbers` custom datasource, whose use of the token is unverified;
  - the pins with no release date, which skip the three-day wait (`docs/DEPENDENCIES.md`).
- [ ] **Step 3: Check the open tolerances.** Where a moved pin touches one, test the
  `docs/REGISTER.md` row again: the MSVC precompiled header bug
  ([issue #2](https://github.com/jmap-world/zganda-platform/issues/2)) when the `[msvc]` pin
  moves its compiler, and the IBT exception for FFmpeg and dav1d
  ([issue #3](https://github.com/jmap-world/zganda-platform/issues/3)) when either moves; the
  archive marks check refuses a stale exception by itself.
- [ ] **Step 4: Done** when every pin is back at its latest version through Renovate's own pull
  requests, and the next nightly publishes.
