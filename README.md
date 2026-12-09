# zganda-platform

Builds the native libraries of [zganda](https://github.com/jmap-world/zganda) (Qt, the KDE
libraries and what they need) from pinned source, in GitHub Actions, for each platform zganda
supports, and publishes them as OCI artifacts.

The design is in `docs/superpowers/specs/2026-12-09-zganda-platform-design.md` and the work plan
in `docs/superpowers/plans/2026-12-09-zganda-platform.md`.

## Working here

- `mise install` installs every tool at the version `mise.toml` pins.
- `just --list` names the recipes; `just ci` runs the gate. Run recipes as
  `mise exec -- just <recipe>` where no mise shell hook is active.
- `just workflows` needs `GITHUB_TOKEN`: a fine-grained, read-only token, or a job token.
