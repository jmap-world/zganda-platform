# Analyzer configuration

What each check in `just ci` runs, what is relaxed and why. `just ci` is the gate: `reuse`,
`workflows`, `secrets`, `scripts`, `fmt-check` and `test`, then a check that the worktree is
unchanged.

## The checks

- `reuse`: `reuse lint`. Every file has a licence and a copyright holder, in its header or
  through `REUSE.toml`.
- `workflows`: actionlint; zizmor as the auditor persona, with `.github/zizmor.yml` as its only
  configuration (`--config`, so no other file is discovered), no inline ignores and strict
  collection; and `pinact run --check --verify-comment`, which requires every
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
- `.github/zizmor.yml` disables zizmor's `self-repository` audit, which asks for GitHub's
  `uses: $/...` form for the repository's own actions and reusable workflows. actionlint 1.7.12
  rejects `$/` as an action without a ref (rhysd/actionlint#711 and #780), and both tools must
  pass, so the workflows keep `uses: ./...`. Every other zizmor audit stays on. Granted by the
  developer on 2026-12-10. Turn the audit on again, and move to `$/`, once actionlint accepts it.
- The Linux container's digest is written in the workflows' `container:` lines as well as in
  `pins/environment.toml`, because zizmor's `unpinned-images` cannot see that an image given by
  an expression is pinned. `test/workflows.test.ts` checks that every image a workflow names
  equals `linux_container`, and Renovate moves all copies in one group ("Linux container").
  Granted by the developer on 2026-12-10.
- The layer binary hardening check (`src/checks/layer-binaries.ts`) skips the files that
  `BUILD_TIME_ONLY` in `src/checks/build-time.ts` names. Each entry names one layer and one
  exact path or one narrow pattern, and gives its reason. Today every entry is for the
  `toolchain` layer:
  - the programs it copies from LLVM's release `bin/`;
  - the shared `libclang_rt.*.so` sanitizer runtimes on Linux;
  - the `libclang_rt.*_osx_dynamic.dylib` runtimes on macOS.

  These are LLVM's prebuilt release files, unchanged. They run only while code is built or
  tested, never ship in an application, and do not meet the platform's flags (no CET, fortify,
  stack protector, BIND_NOW or Control Flow Guard, depending on platform). They are guaranteed
  instead by the release's OpenPGP signature (gpgv) and Sigstore bundle (`gh attestation
  verify`), which the toolchain build checks before it copies them. Everything else is checked
  in every layer, including the same paths in other layers and every toolchain file the list
  does not name. That covers the libc++, libc++abi and libunwind archives and the C start objects
  the toolchain layer compiles itself; their marks and stack protector are also checked member
  by member by `checkMarks` in `src/checks/llvm.ts`. The developer decided on 2026-12-10 that
  the check covers binaries that can ship in an application. Revisit if the toolchain is ever
  built from source with the platform's flags.
