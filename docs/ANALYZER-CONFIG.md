# Analyzer configuration

What each check in `just ci` runs, what is relaxed and why. `just ci` is the gate: `reuse`,
`workflows`, `secrets`, `scripts`, `fmt-check` and `test`, then a check that the worktree is
unchanged.

## The checks

- `reuse`: `reuse lint`. Every file has a licence and a copyright holder, in its header or
  through `REUSE.toml`.
- `workflows`: actionlint; zizmor as the auditor persona, with no configuration, no inline
  ignores and strict collection; and `pinact run --check --verify-comment`, which requires every
  action to be pinned to a commit whose tag comment is true. It needs a `GITHUB_TOKEN`, a
  fine-grained read-only token or a job token; the recipe `_github-token` refuses any other.
- `secrets`: betterleaks over every commit of every ref, ignoring inline allow comments.
- `scripts`: Oxlint on `src/` and `test/`, with every category an error, type-aware, with its
  type check (`--type-check`), and warnings denied. Unused disable directives are errors.
- `fmt-check`: Oxfmt, at 100 columns, over TypeScript, JSON, TOML and YAML. Markdown is left to
  review.
- `test`: `bun test`.

## Granted exceptions

A grant lives in a tool's configuration with its reason, and here.

- `.github/actionlint.yaml` declares the runner label `ubuntu-26.04-arm`, which actionlint 1.7.12
  does not know. Granted by the developer on 2026-12-09. Remove it once actionlint knows the
  label.
- `.github/actionlint.yaml` declares the runner label `ubuntu-26.04`, the x64 runner, for the same
  reason. Granted by the developer on 2026-12-10. Remove it once actionlint knows the label.
