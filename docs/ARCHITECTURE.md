# Architecture

zganda-platform builds the native libraries [zganda](https://github.com/jmap-world/zganda) links (an
LLVM toolchain, the base C libraries, ICU, media, Qt, QtPdf, the KDE libraries and fonts) from
pinned source, and publishes them to GHCR. Every platform is built natively on its own GitHub-hosted
runner, in seven variants, as twelve layers. An application pins a variant by digest, verifies its
attestation and links against it ([`CONSUMING.md`](CONSUMING.md)). The design and its reasons are in
[`superpowers/specs/2026-12-09-zganda-platform-design.md`](superpowers/specs/2026-12-09-zganda-platform-design.md);
this page states how the repository carries it out.

## The repository

| Path | What it holds |
| --- | --- |
| `pins/` | Every version, checksum and digest of what is built, fetched or installed, written once (see [Pins and Renovate](#pins-and-renovate)) |
| `patches/` | The patches of each component, each named with its checksum in `pins/` |
| `src/` | The driver, TypeScript on Bun: the plan, the recipes and layers, the checks, the archives, the identities, publishing and the SBOMs |
| `cmake/` | CMake scripts the KDE builds and consumers include |
| `smoke/` | The smoke program, a Rust and CXX-Qt program built against every variant the way zganda is |
| `test/` | The driver's tests, run by `just test` |
| `.github/workflows/` | The workflows below; `.github/actions/` holds the MSVC install, the GHCR login and the download of layer artifacts |
| `mise.toml` | Every tool's version |

## Platforms, variants and layers

The three platforms and seven variants are `PLATFORMS` and `VARIANTS` in
[`src/platform.ts`](../src/platform.ts); each variant's flags are in
[`src/flags.ts`](../src/flags.ts), and `CONSUMING.md` says what each kind is for.

The layers are `LAYERS` in [`src/layers.ts`](../src/layers.ts), in build order, each with the
layers it is built on:

- `toolchain`, per platform: LLVM's release; on Windows only LLVM's object readers, since MSVC
  compiles.
- `base`, `icu` and `media`, per variant: the C libraries, ICU, and the image, audio and video
  decoders with a decode-only FFmpeg.
- `qt-tools-base` and `qt-tools-rest`, per platform: the Qt the build machine runs, for its tools.
- `qt-base`, `qt-declarative` and `qt-rest`, per variant: the variant's Qt, cut in three so that
  each job fits its time limit on the slowest runner.
- `qtpdf` and `kde`, per variant: QtPdf, built from Qt WebEngine's source, and the KDE libraries.
- `fonts`, once for every platform: data, fetched and not built.

### Identities

A layer's identity is the hash of everything its build depends on (`IdentityInputs` in
[`src/identity.ts`](../src/identity.ts)): its pins, the build code (`BUILD_CODE` in
[`src/build-code.ts`](../src/build-code.ts)) and its patches, the identities of the layers beneath
it, and its environment, which holds the tool versions a build runs, the pinned Xcode or MSVC,
and what the probe jobs read on the runners: the Windows SDK. The plan reuses a layer stored at
its identity ([Saving and resuming](#saving-and-resuming)) and builds every other. A change
therefore rebuilds exactly the layers it can affect.

A build-code file that plainly serves one operating system, listed in `OS_ONLY` of
`src/build-code.ts`, counts only in the identities of that system's layers, so a fix for Windows
rebuilds nothing on macOS. Every other file counts on every system, and a layer of every platform
(`fonts`) counts every file: a file wrongly listed would let a stale layer be reused, so a file is
listed only when it is plainly for one system.

### Builds

Each platform has its own workflow, named for it: `macos-arm64.yml`, `windows-x64.yml` and
`windows-arm64.yml`. Each calls `platform.yml`, which runs
the platform's probe, computes the plan (`src/plan.ts`) and builds what is not stored yet: the
host tools through `tools.yml` when any is missing (`toolchain`, then `base` and `icu` of the
baseline release variant, then `qt-tools-base` and `qt-tools-rest`, after the LLVM release files
are checked against their signatures), the data layers, and each variant through `variant.yml`.
A variant is a chain of `layer.yml` jobs: `base`; `icu` and `media` together; `qt-base`;
`qt-declarative`; `qt-rest`; `qtpdf` and `kde` together; then its smoke test, its SBOMs and its
release. No variant waits for another, and no platform for another. Started by hand, a platform's
workflow builds one variant or all of them.

The checks, the plans, publishing, Renovate and the data layers run on `ubuntu-26.04-arm`, the
runner label written as `runs-on` in those workflows. No layer of a variant is built there: each is
built on its own platform.

Nothing builds on a push or a pull request: `checks.yml`, which runs `just ci`, is the whole of a
pull request's CI, and the scheduled builds find an update that breaks a build.

Each job builds at fixed paths ([`src/build-paths.ts`](../src/build-paths.ts)), so that an archive's
bytes do not depend on where the repository is checked out, and the layers are relocated when
packed.

- **macOS** builds select the pinned Xcode (`xcode` in
  [`pins/environment.toml`](../pins/environment.toml)) and target macOS 15.0. The runners carry
  Homebrew on PATH, and a build must not find a library there, which no consumer has, nor run a
  program there, which the runner image may change, so every macOS build is fenced from
  `/opt/homebrew` and `/usr/local` ([`src/host-fence.ts`](../src/host-fence.ts)):
  - every build step, the host tools' steps and `git apply` on a source included, runs with no
    directory at or below either prefix on PATH, so CMake, Meson, configure scripts and make find
    no program there, and CMake takes none of them as a prefix; the programs a build needs come
    from Xcode (`/usr/bin`), mise, the tools layer and the layers below;
  - CMake loads [`cmake/homebrew-fence.cmake`](../cmake/homebrew-fence.cmake), which sets
    `CMAKE_IGNORE_PREFIX_PATH` to both prefixes, and to MacPorts' `/opt/local` and Fink's `/sw`,
    which CMake also counts as system prefixes, and `CMAKE_IGNORE_PATH` to the `bin`, `sbin`,
    `lib`, `include` and `Frameworks` directories of the two, which some find modules name by
    path;
  - Meson's CMake dependency lookups load the same script through the native file
    `cmake/homebrew-fence.ini`;
  - pkg-config's `PKG_CONFIG_LIBDIR` is the layers' directories alone;
  - CMake is told to run mise's Python by path (`Python3_EXECUTABLE`, `Python_EXECUTABLE`), since
    FindPython searches `Python.framework/Versions/<version>/bin` under both prefixes'
    `Frameworks`, below what the ignored directories cover, and would take Homebrew's.

  The host tools built with CMake and Meson, zstd and pkgconf, are fenced the same way, and so is
  the smoke program: its CMake probe loads the script and its build runs with the fenced PATH, so
  a layer's package that leans on Homebrew fails there. Not fenced: a project's own `if(EXISTS)`
  or glob of a path, as in CMake's deprecated CMakeFindFrameworks module, which only projects on
  policy CMP0173 OLD load; and the layer hooks' commands, which name their programs by path.
- **Windows** builds install the Build Tools release `[msvc]` of `pins/environment.toml` pins
  beside the runner's Visual Studio, enter it with its `vcvarsall.bat`, and refuse unless `cl` is
  the pinned compiler. The Windows SDK is the runner image's: it is not pinned, and the probe
  puts it into every Windows layer's identity. Builds run on `D:`, which has the room, and install
  under `C:/Program Files`, which only an administrator can write.
  The runner image carries dozens of toolchains and libraries: Strawberry Perl's MinGW with its
  `gmake` and broken `pkg-config.bat`, the MinGW in `C:\mingw64`, Git's MinGW and MSYS tools, a
  Win64 OpenSSL, vcpkg, LLVM, Chocolatey's packages, ImageMagick, a CMake and the hosted Python,
  Ruby and Go. The fence keeps what may stay, since a list of what must go would fall behind each
  image update:
  - every build step, the host tools' installs and the smoke program's build included, runs with
    a PATH holding only the directories below `%SystemRoot%`, `%VSINSTALLDIR%` (the pinned MSVC),
    `%WindowsSdkDir%`, mise's data directory and the tools' root. `git apply` keeps git's own
    directory and the smoke build keeps cargo's. The configure scripts and `make` run in the
    pinned MSYS2's shell, named by path, whose wrapper script puts MSYS2's `/usr/bin`, which holds
    its `make` and Perl, on PATH after MSVC's directory; MSYS2's packages are unpacked with its own
    `zstd`, by path;
  - every CMake configure, the smoke probe included, loads
    [`cmake/windows-fence.cmake`](../cmake/windows-fence.cmake), which ignores the image's
    library-carrying prefixes, and the directories under them, that CMake would otherwise derive
    from PATH or that find modules such as FindPerl name by path; Meson's CMake lookups load it
    through `cmake/windows-fence.ini`;
  - CMake is told to run mise's Python by path, as on macOS;
  - on Windows on Arm, Meson builds are given a native file, written into the build directory,
    that runs `gas-preprocessor.pl` with the pinned MSYS2's Perl, both by path: Meson would
    otherwise run the script with a `perl` found on PATH, which holds none.

  Not fenced: a find module's own deeper path, such as FindOpenSSL's `lib/VC/x64/MD` under
  `C:\Program Files\OpenSSL`, and the downloads' unpacking, which runs outside the build steps
  with the runner's `zstd`.

After each build the layer's checks run (`src/checks/`): the hardening marks of every object, the
C runtime of every MSVC object, no path of the build machine in what the layer installs, the
libraries each program needs, and the configuration of FFmpeg. A layer that fails one is not
uploaded. Each layer is packed as a deterministic archive with a record of its inputs.

### Saving and resuming

- **On `main`**, `layer.yml` has `publish.yml` push and sign each layer as soon as it is built,
  so that a later job, run or day takes it from GHCR. `main` takes a layer from an artifact of the
  same run or from GHCR, never from an artifact of an earlier run.
- **On another branch** nothing is pushed or released. A workflow started there by hand takes a
  layer from an artifact of the same run, then from an artifact of an earlier run of the same
  branch in this repository, then from GHCR (`src/locate.ts`). A run of a pull request from a fork
  has its head in another repository, so it never supplies a layer.
- **GHCR** holds only layers that `publish.yml` on `main` pushed and signed, and a layer is taken
  from it only once its attestation verifies on the digest of the manifest read.
- **Just before building**, a layer job looks again (`job.ts stored`) and stops, successful, when
  the layer has been stored since the plan was made. Jobs that would build one layer at one
  identity on one ref share one concurrency group (`layer.yml`), so the later ones find it
  stored. A cold rebuild does neither.
- **`shared.yml`** builds `fonts` and each platform's host tools, which the
  platforms' own runs would otherwise wait for. It is a head start, not a gate: Qt's host tools
  must be of the Qt being built, so a platform whose new tools are missing builds them itself,
  and the data layers too.
- **Steps that use the network** try again after a failure that may pass, so that a host that
  fails for several minutes does not hold back a build or an update. The policy is five attempts,
  30 s, 60 s, 120 s and 240 s apart: it outlasts an outage of several minutes, such as a host that
  times out for over three, and adds at most seven and a half minutes to a failure that does not
  pass. Every job's time limit leaves room for one operation to use the whole of it.
  - The scripts go through `src/retry.ts`. A command (oras, gh, `cargo fetch`) is tried
    again whenever it exits with an error, since its exit code does not say why; one that cannot
    start is not. A download (`src/download.ts`) is tried again only when the connection fails,
    stalls for a minute or breaks off, or the host answers 408, 429 or a server error, and waits
    at least as long as a `Retry-After` asks, up to five minutes; any other answer, a failed write
    of a local file and a checksum that does not match are refused at once. Renovate's post-upgrade
    tasks download the same way.
  - The workflows' own steps follow the same waits: the GHCR login, the artifact downloads, the
    runner's apt in `checks.yml` and `tools.yml`, and the MSVC installer when it exits with one of
    the codes Microsoft documents for a failed download (5003, 8005, -1073720687), or with 1 when
    its log says that it could not fetch the catalogue of the release channel. mise
    (`MISE_HTTP_RETRIES`) and `bun install` (`BUN_CONFIG_HTTP_RETRY_BACKOFF`) retry with their own
    settings, and the actions with theirs: actions/checkout, mise-action, the artifact actions,
    actions/attest and create-github-app-token each retry within seconds, and none can be told
    to wait longer.
  - Compilation is never tried again, since a real failure would take several times as long to
    report. The smoke program's crates are fetched, and tried again, before cargo builds it.
  - A toolchain job checks its LLVM files' Sigstore bundles once: `verify-llvm` checked them,
    trying again, before it started.

### The day

The cron lines of the scheduled workflows give the day's times, in UTC. GitHub starts a scheduled
run late, by two and a half to ten hours in December 2026, so the lines set the order of the runs
and the distance between them, not the hour each starts. When every platform is rebuilt from nothing
on one day, up to about 13 runners are busy at once: six for Windows on x64, four for Windows on
arm64 and three for macOS. A cold run ends with a job for each layer it compares, up to 18 at once
for a few minutes. In order:

- `cold.yml` rebuilds one platform a day, before the day's builds: macOS on Monday, Windows on
  arm64 on Wednesday and Windows on x64 on Friday.
- `stall.yml` runs after every platform's second start has had time to finish a short retry. The
  last start of macOS usually comes after it, and counts in the next day's check. The check reads
  only how long ago each variant passed and each platform reported, not how many runs there were.
- `renovate.yml` runs every three hours, all day. One of its starts comes before the first start
  of `shared.yml`, so that the day's builds take in what merged. A merge while they run does not
  disturb them: a run builds the commit it started from, and a later start builds what the merge
  changed. `shared.yml` starts again later in the day for the same reason.
- The platforms start one after another, hours after the first shared run: the host tools take up
  to five hours on Windows and one to one and a half on macOS, so the shared run has stored them by
  then. Windows on arm64 starts first, then Windows on x64, then macOS.
- macOS starts last because of its runners. GitHub is at times short of them, and cancels a job
  that gets none within 15 minutes. In December 2026 it cancelled about one job in ten of those
  queued from 03:00 to 12:00 UTC, against one in three from 12:00 to 18:00. With GitHub's delay the
  first start usually comes just before the better hours, and the others within or near them.
- Each platform's workflow starts again some hours later: once for Windows, and three times for
  macOS, two hours apart by the cron lines. A later start builds only what is missing, such as a
  layer whose job failed in a way no step can retry, or one a later merge changed, and ends within
  minutes when nothing is. macOS has more starts because a job without a runner stops the layers
  above it, and each start continues where the last one stopped. Its last start usually comes
  before the next shared run.

Starts of one workflow on one ref never overlap and never cancel each other: each scheduled
workflow has one concurrency group per ref, with `queue: max`, under which a start waits its turn
however many wait. No workflow runs another's failed jobs again: the `workflow_run` trigger, which
would do it at once, is refused by zizmor, and the later starts cover it.

### The smoke test

`smoke.yml` builds the smoke program against every layer of a variant with the variant's flags,
checks the binary (its needed libraries, its hardening) and runs its checks: a Kirigami window,
every QML module and every module that the QML files import, each image, media and PDF format, and
translations. The checks run in Arabic, so that the catalogues of Qt and the KDE libraries must load
and the layout must turn from right to left. On macOS they also make a catalogue with the layers'
gettext programs.

## Publishing

Each variant is released alone, at the end of its own chain on `main`, once every layer is stored
and its attestation verifies, its smoke test passed, its SBOMs are valid, and no cold rebuild
holds one of its layers at the identity it is made of (`decideVariant` in
[`src/publish.ts`](../src/publish.ts)). `publish.yml` then pushes its index under a dated tag with
the SBOMs attached, attests it, and moves the variant's tag last, unless a later run has released
the variant or a cold rebuild has held one of its layers since the decision. Nothing about another
variant counts: variants may be at different versions, and a variant that fails keeps its last
release.
A variant whose layers are those of its current index gets no new index, and a run that built
none of its layers and finds its current release made of them, with no cold rebuild holding one,
skips the smoke test, the SBOMs and the decision (`src/publish/current.ts`). A platform's workflow
started by hand with `full` goes the whole way for every variant, to test a change to the smoke
test on variants that did not change.

`publish.yml` on `refs/heads/main` is the one signer, for layers and indexes alike: a Sigstore
certificate names the workflow file that defines the signing job, also when another workflow
calls it. The jobs that build never hold the right to push or sign, and no layer or index is
pushed from another ref or from a cold rebuild.

- **Status.** On `main`, each variant's run records what it came to, and each platform's run
  that it reported. `stall.yml` fails, naming each, for a variant that has not passed and a
  platform that has not reported within `STALL_HOURS` (`src/publish/stall.ts`). A platform that
  cannot build keeps its last releases, and the stall check names each of its variants that has
  stopped passing; the platform itself still reports.
- **Cold rebuilds.** `cold.yml` rebuilds one platform from nothing, reusing no layer, and compares
  each archive with the one stored at the same identity, byte for byte. Each layer is built only on
  the layers below as the same run rebuilt them, so a layer that fails stops those above it. A layer
  that differs holds only the variants made of it at that identity, until a later cold run
  reproduces it or its identity changes; what is already released stays usable. A layer whose
  identity has nothing stored is named in the summary, and neither holds nor clears. `fonts` is
  compared in the `macos-arm64` run.

[`OCI.md`](OCI.md) gives the artefacts, tags, status records and attestations, and
[`SBOM.md`](SBOM.md) the two SBOMs. The reasons for building and publishing each platform and
variant apart are in
[`superpowers/specs/2026-12-17-ci-split-design.md`](superpowers/specs/2026-12-17-ci-split-design.md).

## Pins and Renovate

Every version, checksum and digest is written once, in `pins/`. The exceptions are the tool versions
in `mise.toml`, the action commits and the Renovate image's digest in the workflows, and the smoke
program's crates in `smoke/Cargo.lock`.

With the exceptions below, Renovate moves every pin to its latest release as soon as it appears, through the managers and
datasources of [`renovate.json`](../renovate.json): a `# renovate:` comment above each version in
`pins/` names its datasource. A pin that moves empties its checksums, and two post-upgrade tasks
fill them in the same pull request: `bun src/build-tools-pin.ts` fills the compiler and
bootstrapper of a moved Build Tools release, and `bun src/pin-sums.ts pins` downloads every file
whose checksum is empty and writes it. The Xcode pin moves among the Xcodes the `macos-26` runner
image installs, read from the image's toolset file in actions/runner-images. That file can list
an Xcode a few days before the image that installs it reaches every runner, so once such a pull
request merges, the macOS builds fail at their Xcode check until the image lands, and pass at a
start after it.
The marker's `packageName` names the toolset file of the macOS runner label (`toolset-26` for
`macos-26`) and follows it by hand: when the label moves, the macOS jobs' Xcode check fails, naming
the Xcode it did not find, until the marker names the new label's file.

The LLVM pin moves only to a release that has every file the toolchain layer downloads. LLVM uploads
a release's archives, their OpenPGP signatures and their Sigstore bundles over days, and some
releases never get them all, so Renovate reads LLVM's releases through the `llvm-releases`
datasource of `renovate.json`. It keeps only a release whose assets hold the four archives of
`pins/toolchain.toml` (the two Windows platforms', macOS's and the Linux arm64 archive the checks
host reads `llvm-readobj` from), each beside its `.sig` and its `.jsonl`, which `verify-llvm` and
the toolchain jobs check, and leaves out the rest. When the newest release is incomplete, the newest
complete release above the pin is offered, and each Renovate run reads the list again, so a late
upload is taken at the next run. A test keeps the datasource's file names equal to the pin's urls.

Rust, in `mise.toml`, waits for LLVM. The platform's linker on macOS cannot read the bitcode of a
newer LLVM, so `test/llvm.test.ts` refuses a rustc whose LLVM is newer than the pinned one. The pull
request of such a Rust update stays open and red while the others merge. Once the LLVM pin has moved
far enough, Renovate rebases it, its checks pass and it merges. Renovate does not merge by itself an
update it has merged before, such as one that was then moved back; `recreateWhen` in `renovate.json`
lifts that for Rust.

The KDE pins follow the tags of KDE's mirrors on GitHub (`github.com/KDE/<project>`), which carry the
tags of KDE's own GitLab, invent.kde.org: lookups there fail from GitHub's runners, where Renovate
runs. Only `vX.Y.Z` tags are read, so release candidates are left out. The tarballs still come from
download.kde.org. kirigami-app-components follows its main branch instead, until its releases
settle: its pin is a commit, its tarball comes from the GitHub mirror, and Renovate opens its pull
request only on Mondays (UTC), since each move rebuilds every variant's KDE layer.

The GitHub runner labels are pins too, written in two places: each platform's `runner` in
`src/platform.ts`, which the layer and smoke jobs run on, and the literal `runs-on` of the other
jobs, the probes among them. Renovate moves every copy in one pull request, through the
`github-runners` datasource: its github-actions manager reads the workflows, and a regex manager
`src/platform.ts`. A probe must run on the image its platform's layers build on, so a test
refuses a workflow job named for a platform (such as `probe-windows-x64`) whose `runs-on` is not
that platform's `runner`.

Related pins move together: LLVM alone, Qt's modules, Qt WebEngine, KDE Frameworks, Plasma's
packages, CXX-Qt's crates, and the GitHub runner labels.

The lock files pin what no manifest names: `smoke/Cargo.lock` the crates beneath `cxx` and
CXX-Qt, and `bun.lock` the packages beneath the scripts' own. Renovate refreshes both once a week,
on Mondays (UTC), in one pull request that merges like any other. A refresh of `bun.lock` that
moves a package the build code loads changes every identity, and so rebuilds every layer.

What Renovate does not move, and why:

- the LLVM release keys in `pins/keys/`, added by hand when LLVM signs with a new key;
- the SPDX schemas of `[[schema]]`, fixed by the SBOM's format version;
- the Windows SDK, which is the runner image's and is not pinned;
- the url and sha256 of the binary-check fixtures in `test/fixtures/bin/fixtures.toml`, a release
  asset of this repository that changes only when the fixtures are built again.

[`.github/workflows/renovate.yml`](../.github/workflows/renovate.yml) runs Renovate self-hosted, as
a GitHub App, every three hours, after every push to `main`, when a person edits the dependency
dashboard, and on request. Each run merges at most one pull request: the others are then behind
`main`, and must be rebased and pass their checks again. Nothing starts Renovate when those checks
end, so the next scheduled run merges the next one. When a datasource's host answers a
server error or 429, Renovate stops the repository with `external-host-error` and updates nothing;
it tries such a request again only twice, within seconds. The workflow therefore sets
`exitCodeForErrors`, so that such a run exits with an error, runs Renovate up to three times, 5
and then 10 minutes apart, and fails the job when the last run fails. A lookup that fails in any
other way, such as a refusal, does not stop Renovate, which makes the other updates and exits with
success. The workflow's last step therefore reads the report of the last run and fails the job,
naming the pin and its source, when a lookup failed, and when the report is missing or lists no
dependency. A dependency that is disabled or skipped is not a failure. A Renovate pull request runs
`checks.yml` like any other, and Renovate merges it, with a squash through the API, once every check
has passed and while the repository variable `PLATFORM_AUTOMERGE` is `enabled`. Otherwise Renovate
opens pull requests and merges none. The scheduled builds after the merge find an update that breaks
a build, and the variants it breaks keep their last release. A Renovate pull request holds one
commit, which Renovate makes through the API and GitHub signs, so a squash loses no history, and
GitHub signs the squashed commit on `main`; a rebase merge through GitHub would leave it unsigned.
Every other pull request lands by a local fast-forward of `main` to its signed commits and is never
squashed. The post-upgrade tasks may run only the two commands the workflow allows
(`RENOVATE_ALLOWED_COMMANDS`).

### Repository settings

Set by the developer, in the repository's settings:

- **The `renovate` environment**, with a deployment branch policy that admits `main` alone, and
  in it:
  - the variable `RENOVATE_APP_CLIENT_ID`: the client ID of the GitHub App Renovate acts as;
  - the secret `RENOVATE_APP_PRIVATE_KEY`: a private key of that App.
- **The GitHub App** installed on this repository, with the permissions the workflow's token asks
  for: checks, contents, issues, pull requests, statuses and workflows to write, and Dependabot
  alerts to read.
- **The repository variable `PLATFORM_AUTOMERGE`**, set to `enabled` when Renovate may merge its
  own pull requests; any other value, or none, stops every merge from the next run.
- **No rules on `main`.** `main` has no branch protection and no ruleset, so nothing on GitHub
  stops an untested commit. What does is that Renovate merges a pull request only once its checks
  have passed, and that every other change lands only as a commit whose checks have passed.
- **The GHCR package** `ghcr.io/jmap-world/zganda-platform`, public, linked to this repository,
  with write access for its workflows.

## Open tolerances that wait on upstream

[`REGISTER.md`](REGISTER.md) lists every accepted gap and tolerance. One waits on an upstream fix
and is tested again whenever its pin moves:

- Qt and KCoreAddons are built without precompiled headers on Windows: the pinned MSVC's code
  generator cannot open a precompiled header named with forward slashes under `/GL`. Tested again
  whenever `[msvc]` moves its compiler ([issue #2](https://github.com/jmap-world/zganda-platform/issues/2)).

## Further reading

- [`CONSUMING.md`](CONSUMING.md): the variants, and how an application gets, checks and links
  one.
- [`OCI.md`](OCI.md) and [`SBOM.md`](SBOM.md): what is published, and its SBOMs.
- [`DEPENDENCIES.md`](DEPENDENCIES.md): every component, tool, package and action, and why.
- [`REGISTER.md`](REGISTER.md): the accepted gaps and tolerances.
- [`SPIKES.md`](SPIKES.md): what was measured before it was built on.
- [`ANALYZER-CONFIG.md`](ANALYZER-CONFIG.md): the repository's checks and their configuration.
