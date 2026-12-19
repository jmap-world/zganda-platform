# Drop Linux: the platform builds for macOS and Windows only

This design removes Linux from zganda-platform. It changes
[the platform's design](2026-12-09-zganda-platform-design.md) and
[the CI split](2026-12-17-ci-split-design.md) wherever they name Linux, and leaves the rest of
both standing. Both are finished records and stay as written; the evergreen documents are
rewritten in place to state the design without Linux.

## Why

zganda will ship on Linux as a Flatpak on KDE's runtime (`org.kde.Platform`), which provides Qt
and the KDE Frameworks as shared libraries. A Linux build of our own Qt and KDE would then serve
nothing.

The static Linux build also met a limit of KDE itself. Linked statically, KIO 6.33 starts no
worker but `data:`, not even `file:`: `Worker::createWorker` hands a static plugin's name to
`QPluginLoader`, which finds only files on disk (`core/worker.cpp:448-453`). On Plasma the file
dialog is KIO's own, in the process, so it could not list a folder. A shared Linux build would
fix that but would change the architecture, rebuild every Linux layer, and leave zganda to ship
about a hundred shared libraries. The KDE runtime already is that build, maintained by KDE.

Linux also costs the most in CI: eight of the fifteen variants, the build container, the apt
pins, 29 Linux-only components with their patches, and the headless desktop tests.

## Goals

- zganda-platform builds, checks, publishes and smoke-tests macOS arm64, Windows x64 and Windows
  arm64, and nothing else.
- Everything that exists only for Linux is deleted: code, pins, patches, tests, workflows,
  register rows and documentation.
- macOS and Windows behave exactly as before: same layers, same components, same flags, same
  checks.

## Not goals

- No change to how macOS and Windows are built, beyond removing a Linux case from shared code.
- No Flatpak work here. How zganda builds and ships its Flatpak belongs to zganda's own records,
  and zganda's repository is not touched by this work.
- No new Linux-free redesign of shared code. Where a function had a Linux branch, the branch goes;
  the function is not rewritten for its own sake.

## Approaches considered

1. **Remove Linux completely (chosen).** One change deletes every Linux workflow, variant,
   component, patch, recipe branch, check, test and document row. Less code, faster CI, and
   Renovate stops moving pins that nothing builds.
2. **Switch Linux off but keep its code.** Remove the workflows and variants, keep the recipes and
   patches in case Linux returns. Quicker, but the code rots without CI and Renovate keeps
   updating pins that nothing builds.
3. **Keep a Linux tools layer only.** Nothing needs one: the host tools of each platform are built
   on that platform.

The developer chose approach 1.

## What goes

- **Workflows:** `linux-arm64.yml` and `linux-x64.yml`, and every Linux case in the reusable
  workflows (container jobs, apt installation, Linux runner labels, the Linux arms of matrices).
  The organisation's 20 runners then serve the three remaining platforms.
- **Platforms and variants:** `linux-x64` and `linux-arm64` and their eight variants
  (`src/platform.ts`), with their flags, target CPUs, and the ASan variant, which exists only on
  Linux.
- **Environment pins:** the apt packages that only Linux variant jobs install
  (`pins/environment.toml`), and `linux_container` and the apt snapshot with the code that
  installs them, unless a job that stays (below) still runs in that image.
- **Components:** every component whose `platforms` names only Linux, with its patches and its
  `DEPENDENCIES.md` row: in base, expat, fontconfig, libxkbcommon, wayland-protocols, libdbus,
  openssl, libcups, dotconf, libsndfile, speech-dispatcher, hunspell, libogg, libvorbis, libltdl
  and libcanberra; in qt, qtwayland; in kde, plasma-wayland-protocols, kcodecs, kitemviews,
  kdbusaddons, kglobalaccel, kservice, solid, kcompletion, kbookmarks, kjobwidgets, kio,
  plasma-integration and fcitx5-qt. A component that names Linux among other platforms loses
  Linux from its list and its Linux-only options and patch hunks.
- **The dictionaries layer,** which only Linux variants hold, if nothing on macOS or Windows reads
  it. The plan confirms this before deleting it.
- **Linux-only code paths:** ELF handling in the checks, the needed-library lists for Linux, the
  Linux cases of recipes (`linuxOptions`, `find-installed.cmake`, the Linux pkg-config, NASM and
  zstd from apt), the headless desktop tests (`src/smoke/desktop*.ts`, weston, sway, the mock
  portal), and their tests and fixtures.
- **Register and documents:** REGISTER rows that apply only to Linux; Linux columns, rows and
  sections in `ARCHITECTURE.md`, `CONSUMING.md`, `DEPENDENCIES.md`, `ANALYZER-CONFIG.md`, `OCI.md`,
  `SBOM.md` and the README; the Linux sections of `CLAUDE.md`.
- **Published Linux artefacts** in GHCR stay where they are; nothing new is pushed. Removing them
  is a separate step for the developer.

## What stays

- Linux as a CI host. Ubuntu runners keep running the checks, the planning, publishing,
  Renovate and the shared data layers (fonts). Linux stops being a target, not a host. If the
  data layers build in the pinned container, the image and the apt packages they install stay,
  so their layer keys do not change.
- Code that is shared and still used by macOS or Windows, even when it was written first for
  Linux.
- The checks that apply to macOS and Windows: compiled paths with Mach-O load commands, needs,
  hardening, SBOM, signatures.
- The finished specs and plans, and `docs/SPIKES.md` and `docs/spikes/`, which are dated records.

## Landing it

One branch, one pull request. The gate (`just ci`) passes, and `just workflows` passes. The pull
request is reviewed, then landed by local fast-forward. After it lands, the three platform
workflows are dispatched and must build every layer of every macOS and Windows variant. Since a
layer's key hashes all build code, every layer rebuilds once.

## Left to the builder

- The order of deletions and how to split them into commits.
- Whether a shared helper that keeps only one caller is folded into it.
- Finding Linux-only items not named above; each is deleted under the same rule, and listed in
  the pull request.
