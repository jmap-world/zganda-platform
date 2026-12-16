# Architecture

zganda-platform builds the native libraries [zganda](https://github.com/jmap-world/zganda) links
(an LLVM toolchain, the base C libraries, ICU, media, Qt, QtPdf, the KDE libraries, fonts and
dictionaries) from pinned source, and publishes them to GHCR. Every platform is built natively on
its own GitHub-hosted runner, in fifteen variants, as thirteen layers. An application pins a
variant by digest, verifies its attestation and links against it
([`CONSUMING.md`](CONSUMING.md)). The design and its reasons are in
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
| `.github/workflows/` | The workflows below; `.github/actions/` holds the MSVC install and the GHCR login |
| `mise.toml` | Every tool's version |
| `blocked.toml` | Platforms the nightly leaves out, each naming the component that cannot be built there |

## Platforms, variants and layers

The five platforms and fifteen variants are `PLATFORMS` and `VARIANTS` in
[`src/platform.ts`](../src/platform.ts); each variant's flags are in
[`src/flags.ts`](../src/flags.ts), and `CONSUMING.md` says what each kind is for.

The layers are `LAYERS` in [`src/layers.ts`](../src/layers.ts), in build order, each with the
layers it is built on:

- `toolchain`, per platform: LLVM's release, and on Linux its C++ runtime built with the
  platform's hardening; on Windows only LLVM's object readers, since MSVC compiles.
- `base`, `icu` and `media`, per variant: the C libraries, ICU, and the image, audio and video
  decoders with a decode-only FFmpeg.
- `qt-tools-base` and `qt-tools-rest`, per platform: the Qt the build machine runs, for its tools.
- `qt-base`, `qt-declarative` and `qt-rest`, per variant: the variant's Qt, cut in three so that
  each job fits its time limit on the slowest runner.
- `qtpdf` and `kde`, per variant: QtPdf, built from Qt WebEngine's source, and the KDE libraries.
- `fonts` and `dictionaries`, once for every platform: data, fetched and not built.

### Identities

A layer's identity is the hash of everything its build depends on (`IdentityInputs` in
[`src/identity.ts`](../src/identity.ts)): its pins, the build code (`BUILD_CODE` in
[`src/build-code.ts`](../src/build-code.ts)) and its patches, the identities of the layers beneath
it, and its environment, which holds the tool versions a build runs, the pinned container or
Xcode or MSVC, and what the probe jobs read on the runners: the Windows SDK, and on Linux the
versions apt resolves for the layer's packages and their dependencies. The plan reuses a layer
GHCR holds at its identity, once its attestation verifies, and builds every other. A change
therefore rebuilds exactly the layers it can affect, on every platform.

### Builds

`build.yml` runs the probes, computes the plan (`src/plan.ts`) and calls `layer.yml` once for each
layer to build, after the layers beneath it. Each job builds at fixed paths
([`src/build-paths.ts`](../src/build-paths.ts)), so that an archive's bytes do not depend on where
the repository is checked out, and the layers are relocated when packed.

- **Linux** builds run in `ubuntu:24.04` pinned by digest (`linux_container` in
  [`pins/environment.toml`](../pins/environment.toml)), whose glibc is the oldest a binary built
  on it runs on. The build steps keep the network: the job's container refuses `unshare`, so a
  build cannot be put in a namespace without one ([`SPIKES.md`](SPIKES.md)). Every source is
  fetched and checked in a step before the build, which reads it from the cache.
- **macOS** builds select the pinned Xcode (`xcode` in `pins/environment.toml`) and target
  macOS 15.0.
- **Windows** builds install the Build Tools release `[msvc]` of `pins/environment.toml` pins
  beside the runner's Visual Studio, enter it with its `vcvarsall.bat`, and refuse unless `cl` is
  the pinned compiler. The Windows SDK is the runner image's: it is not pinned, and the probe
  puts it into every Windows layer's identity. Builds run on `D:`, which has the room, and install
  under `C:/Program Files`, which only an administrator can write.

After each build the layer's checks run (`src/checks/`): the hardening marks of every object, the
C runtime of every MSVC object, no path of the build machine in what the layer installs, the
libraries each program needs, and the configuration of FFmpeg. A layer that fails one is not
uploaded. Each layer is packed as a deterministic archive with a record of its inputs.

### The smoke test

`smoke.yml` builds the smoke program against every layer of a variant with the variant's flags,
checks the binary (its needed libraries, its hardening) and runs its checks: a Kirigami window,
every QML module, each image, media and PDF format, translations, and on Linux the desktop
integration under headless Wayland compositors with a mock portal (`src/smoke/desktop.ts`). ASan
variants run it under the sanitizers.

## Publishing

`nightly.yml`, every night after Renovate's run, builds what GHCR does not hold, pushes and
attests each new layer, runs the smoke test and writes the SBOMs of every variant, and publishes
all or nothing: each variant's tag moves only once every variant of every platform not in
`blocked.toml` has passed. `cold.yml` rebuilds every layer from nothing once a week and compares
each with the published one; a difference holds every nightly until it is fixed. `stall.yml` fails
when the platform stops moving without a run failing loudly. [`OCI.md`](OCI.md) gives the
artefacts, tags, statuses and attestations, and [`SBOM.md`](SBOM.md) the two SBOMs.

Only `nightly.yml` on `main` pushes or attests. A pull request's `build.yml` builds and
smoke-tests the layers it changes, reusing every other from GHCR, and pushes nothing.

## Pins and Renovate

Every version, checksum and digest is written once, in `pins/`. The exceptions are the tool
versions in `mise.toml`, the action commits and the Renovate image's digest in the workflows, the
Linux container's digest, written again in each workflow job that runs in it (a test keeps the
copies equal), and the smoke program's crates in `smoke/Cargo.lock`.

Renovate moves every pin, with a three-day minimum release age, through the managers and
datasources of [`renovate.json`](../renovate.json): a `# renovate:` comment above each version in
`pins/` names its datasource. A pin that moves empties its checksums, and two post-upgrade tasks
fill them in the same pull request: `bun src/build-tools-pin.ts` fills the compiler and
bootstrapper of a moved Build Tools release, and `bun src/pin-sums.ts pins` downloads every file
whose checksum is empty and writes it. The Xcode pin moves among the Xcodes the `macos-26` runner
image installs, read from the image's toolset file in actions/runner-images. That file can list
an Xcode a few days before the image that installs it reaches every runner, so such a pull request
fails at the macOS jobs' Xcode check until the image lands, and passes when it is rebased after.
The marker's `packageName` names the toolset file of the macOS runner label (`toolset-26` for
`macos-26`) and follows it by hand: when the label moves, the macOS jobs' Xcode check fails, naming
the Xcode it did not find, until the marker names the new label's file.

The GitHub runner labels are pins too, written in two places: each platform's `runner` in
`src/platform.ts`, which the layer and smoke jobs run on, and the literal `runs-on` of the other
jobs, the probes among them. Renovate moves every copy in one pull request, through the
`github-runners` datasource: its github-actions manager reads the workflows, and a regex manager
`src/platform.ts`. A probe must run on the image its platform's layers build on, so a test
refuses a workflow job named for a platform (such as `probe-windows-x64`) whose `runs-on` is not
that platform's `runner`.

Related pins move together: LLVM alone, Qt's modules, Qt WebEngine, KDE Frameworks, Plasma's
packages, every copy of the Linux container's digest, and the GitHub runner labels.

The lock files pin what no manifest names: `smoke/Cargo.lock` the crates beneath `cxx` and
CXX-Qt, and `bun.lock` the packages beneath the scripts' own. Renovate refreshes both once a week,
on Mondays (UTC), in one pull request that merges like any other. A refresh of `bun.lock` that
moves a package the build code loads changes every identity, and so rebuilds every layer.

What Renovate does not move, and why:

- the LLVM release keys in `pins/keys/`, added by hand when LLVM signs with a new key;
- the SPDX schemas of `[[schema]]`, fixed by the SBOM's format version;
- the `[[apt]]` packages, which carry no version: the probe's resolved versions in each Linux
  layer's identity rebuild a layer whose packages changed;
- the Windows SDK, which is the runner image's and is not pinned;
- the url and sha256 of the binary-check fixtures in `test/fixtures/bin/fixtures.toml`, a release
  asset of this repository that changes only when the fixtures are built again;
- the action pins of the archived spike workflows under `docs/spikes/`, which never run and which
  no manager reads.

[`.github/workflows/renovate.yml`](../.github/workflows/renovate.yml) runs Renovate self-hosted, as
a GitHub App, every day an hour before the nightly, after every push to `main`, when a person edits
the dependency dashboard, and on request. A bump pull request builds through `build.yml` like any
other, and Renovate merges it, with a squash through the API, once every check has passed and while
the repository variable `PLATFORM_AUTOMERGE` is `enabled`. Otherwise Renovate opens pull requests
and merges none. A bump pull request holds one commit, which Renovate makes through the API and
GitHub signs, so a squash loses no history, and GitHub signs the squashed commit on `main`; a rebase
merge through GitHub would leave it unsigned. Every other pull request lands by a local fast-forward
of `main` to its signed commits and is never squashed. The post-upgrade tasks may run only the two
commands the workflow allows (`RENOVATE_ALLOWED_COMMANDS`).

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
- **The rules of `main`**, which must let the App merge a pull request whose checks have passed.
- **The GHCR package** `ghcr.io/jmap-world/zganda-platform`, public, linked to this repository,
  with write access for its workflows.

## Open tolerances that wait on upstream

[`REGISTER.md`](REGISTER.md) lists every accepted gap and tolerance. Two wait on an upstream fix
and are tested again whenever their pin moves:

- Qt is built without precompiled headers on Windows: the pinned MSVC's code generator cannot open
  a precompiled header named with forward slashes under `/GL`. Tested again whenever `[msvc]`
  moves its compiler ([issue #2](https://github.com/jmap-world/zganda-platform/issues/2)).
- FFmpeg's and dav1d's x64 assembly objects carry no IBT mark, and the archive marks check lets
  those objects lack IBT alone. Tested again whenever FFmpeg or dav1d moves; the check refuses an
  exception that is no longer needed
  ([issue #3](https://github.com/jmap-world/zganda-platform/issues/3)).

## Further reading

- [`CONSUMING.md`](CONSUMING.md): the variants, and how an application gets, checks and links
  one.
- [`OCI.md`](OCI.md) and [`SBOM.md`](SBOM.md): what is published, and its SBOMs.
- [`DEPENDENCIES.md`](DEPENDENCIES.md): every component, tool, package and action, and why.
- [`REGISTER.md`](REGISTER.md): the accepted gaps and tolerances.
- [`SPIKES.md`](SPIKES.md): what was measured before it was built on.
- [`ANALYZER-CONFIG.md`](ANALYZER-CONFIG.md): the repository's checks and their configuration.
