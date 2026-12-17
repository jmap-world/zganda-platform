# zganda-platform

Builds the native libraries of [zganda](https://github.com/jmap-world/zganda) (an LLVM toolchain,
the base C libraries, ICU, media, Qt, QtPdf, the KDE libraries, fonts and dictionaries) from
pinned source, in GitHub Actions, natively on each platform zganda supports: macOS arm64, Linux
x64 and arm64, and Windows x64 and arm64. Each platform builds on its own schedule, every day,
and each of the fifteen variants is published alone to `ghcr.io/jmap-world/zganda-platform` once
it passes, attested, with its SBOMs. Renovate keeps every pin current.

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how the platform is built, published and kept
  up to date, and the repository settings it needs.
- [`docs/CONSUMING.md`](docs/CONSUMING.md): the variants, and how an application gets, verifies
  and links one.
- [`docs/OCI.md`](docs/OCI.md) and [`docs/SBOM.md`](docs/SBOM.md): what is published.
- [`docs/DEPENDENCIES.md`](docs/DEPENDENCIES.md) and [`docs/REGISTER.md`](docs/REGISTER.md): what
  is built and why, and the gaps and tolerances accepted.

The design is in `docs/superpowers/specs/2026-12-09-zganda-platform-design.md` and the work plan
in `docs/superpowers/plans/2026-12-09-zganda-platform.md`.

## Working here

- `mise install` installs every tool at the version `mise.toml` pins.
- `just --list` names the recipes; `just ci` runs the gate. Run recipes as
  `mise exec -- just <recipe>` where no mise shell hook is active.
- `just workflows` needs `GITHUB_TOKEN`: a fine-grained, read-only token, or a job token.
- Every platform builds on its own GitHub runner, through its own workflow, such as `linux-x64.yml`.
  A push or a pull request runs only `checks.yml`, which runs `just ci`, and builds nothing. To
  build a branch, start a platform's workflow on it by hand: it builds what is not stored and reuses
  the rest, from GHCR or from earlier runs of the branch, and pushes nothing.
