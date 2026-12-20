# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

set shell := ["mise", "exec", "--", "bash", "-euo", "pipefail", "-c"]

# What Oxfmt formats: TypeScript, JSON, TOML and YAML; Markdown is left to review.
oxfmt_paths := "'**/*.ts' '**/*.json' '**/*.toml' '**/*.yml' '**/*.yaml'"

# Lists the recipes.
default:
    @just --list

# Checks REUSE compliance.
reuse:
    reuse lint

# Fails unless GITHUB_TOKEN is a fine-grained token (`github_pat_`) or a job token (`ghs_`), and
# says which kind it is, never the value. The recipes that ask GitHub's API depend on it.
_github-token:
    #!/usr/bin/env -S mise exec -- bash
    set -euo pipefail
    case "${GITHUB_TOKEN:-}" in
        github_pat_?*) echo "GITHUB_TOKEN: a fine-grained personal access token" ;;
        ghs_?*) echo "GITHUB_TOKEN: a GitHub Actions job token" ;;
        "") echo "GITHUB_TOKEN is empty; pass a fine-grained, read-only, public-repositories token" >&2; exit 1 ;;
        gho_*) echo "GITHUB_TOKEN is an OAuth token; only github_pat_ and ghs_ are accepted" >&2; exit 1 ;;
        ghp_*) echo "GITHUB_TOKEN is a classic personal access token; only github_pat_ and ghs_ are accepted" >&2; exit 1 ;;
        ghu_*) echo "GITHUB_TOKEN is a user-to-server token; only github_pat_ and ghs_ are accepted" >&2; exit 1 ;;
        ghr_*) echo "GITHUB_TOKEN is a refresh token; only github_pat_ and ghs_ are accepted" >&2; exit 1 ;;
        *) echo "GITHUB_TOKEN is of no kind this recipe accepts; only github_pat_ and ghs_ are" >&2; exit 1 ;;
    esac

# Checks the workflows with actionlint, zizmor (only .github/zizmor.yml, no inline ignores) and
# pinact.
workflows: _github-token
    actionlint
    zizmor --persona=auditor --config .github/zizmor.yml --no-ignores --strict-collection .github/workflows
    pinact run --check --verify-comment

# Scans every commit of every ref for secrets, ignoring inline allow comments and redacting. It
# only detects: no credential is sent to its provider to be checked. .betterleaksignore lists the
# exact values that are not secrets; betterleaks reads no ignore file unless one is named.
secrets:
    betterleaks git --no-allow-signatures --ignore-file .betterleaksignore --redact --no-color --no-banner .

# Installs the scripts' packages from the frozen lock, and what the tests of the binary checks
# need: the pinned LLVM release's `llvm-readobj`, into build/llvm-readobj, and the fixtures that
# test/fixtures/bin/fixtures.toml names, into build/fixtures/bin.
setup:
    bun install --frozen-lockfile
    bun src/llvm-readobj.ts install
    bun test/fixtures/bin/install.ts

# Lints and type-checks the scripts. `--bun` runs Oxlint on Bun: its launcher asks for `node`,
# which mise.toml hides here, and without the flag bunx would run any Node on PATH or fail on
# mise's shim.
scripts:
    bunx --bun oxlint --type-aware --type-check --deny-warnings src/ test/

# Rewrites every file Oxfmt formats. Oxfmt runs on Bun (`--bun`) for the same reason as Oxlint in
# `scripts`.
fmt:
    bunx --bun oxfmt {{oxfmt_paths}}

# Checks the formatting of every file Oxfmt formats.
fmt-check:
    bunx --bun oxfmt --check {{oxfmt_paths}}

# Fetches the schemas the SBOM validators read, as the `[[schema]]` entries of
# pins/environment.toml name them, into schemas/, which git ignores, and checks each SHA-256.
schemas:
    bun src/sbom/validate.ts schemas

# Runs the tests: the scripts', and those of the smoke program's file-API reader and qmake check,
# which need no Qt. Cargo builds into build/, which git ignores.
test: schemas
    bun test
    cargo test --locked --manifest-path smoke/Cargo.toml --target-dir build/smoke-target -p smoke-fileapi -p smoke-qmake-check

# Runs the repository checks, then fails if the worktree changed.
ci: reuse workflows secrets scripts fmt-check test
    test -z "$(git status --porcelain)" || { echo "the worktree changed:" >&2; git status --porcelain >&2; exit 1; }
