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
- `secrets`: betterleaks over every commit of every ref, ignoring inline allow comments, with
  detection only (no credential is sent to its provider) and every finding redacted. Merge
  commits are not diffed: their changes are their branches' commits, and the repository merges
  by rebase.
- `scripts`: Oxlint on `src/` and `test/`, with every category an error, type-aware, with its
  type check (`--type-check`), and warnings denied. Unused disable directives are errors.
- `fmt-check`: Oxfmt, at 100 columns, over TypeScript, JSON, TOML and YAML. Markdown is left to
  review.
- `test`: `bun test`.

## Granted exceptions

A grant lives in a tool's configuration with its reason, and here.

- `.betterleaksignore` holds the SHA-256 of two exact values that betterleaks 2 reports as
  `generic-api-key` at low confidence: `h263_videotoolbox` and `h264_videotoolbox`, FFmpeg
  decoder names in `pins/media.toml`, added in commit 7ba4705. They are in the history, so no
  change to the files can remove them. An entry matches only its exact value, so every other
  finding of the rule, at every confidence, is still reported. `just secrets` names the file
  with `--ignore-file`, since betterleaks 2 reads no ignore file unless one is named. Granted by
  the developer on 2026-12-19. Add an entry only for an exact value proved not to be a secret.

- `.oxlintrc.json` turns off Oxlint's `unicorn/number-literal-case`. oxfmt owns the case of
  numeric literals: it writes hexadecimal digits in lowercase (`0xaa64`), and the rule wants them in
  uppercase. Oxlint's version of the rule takes no options, so no setting satisfies both tools.
  `eslint-config-prettier` turns the same rule off for the same reason. Every other `unicorn` rule
  stays on, `numeric-separators-style` among them. Granted by the developer on 2026-12-16.
  Turn it on again once the formatter and the rule agree on a case.

- `.github/actionlint.yaml` declares the runner label `ubuntu-26.04-arm`, which actionlint 1.7.12
  does not know. Granted by the developer on 2026-12-09. Remove it once actionlint knows the
  label.
- `.github/actionlint.yaml` ignores, in the workflows, the one message actionlint 1.7.12 gives for
  the `queue` key of `concurrency`: `unexpected key "queue" for "concurrency" section`. GitHub
  documents the key: `queue: max` keeps every waiting run or job in a group, where by default a
  newer one cancels the one waiting. layer.yml needs it, so that calls waiting for the same layer
  are not cancelled. actionlint does not know the key yet (rhysd/actionlint#657; the fix,
  rhysd/actionlint#654, is not in a release). The pattern names `queue` and the list of keys
  actionlint expects, so any other unknown key of `concurrency` is still reported; actionlint does
  not check the key's value meanwhile. Granted by the developer on 2026-12-17. Remove it once an
  actionlint release accepts the key.
- `.github/zizmor.yml` disables zizmor's `self-repository` audit, which asks for GitHub's
  `uses: $/...` form for the repository's own actions and reusable workflows. actionlint 1.7.12
  rejects `$/` as an action without a ref (rhysd/actionlint#711 and #780), and both tools must
  pass, so the workflows keep `uses: ./...`. Every other zizmor audit stays on. Granted by the
  developer on 2026-12-10. Turn the audit on again, and move to `$/`, once actionlint accepts it.
- The layer binary hardening check (`src/checks/layer-binaries.ts`) skips the files that
  `buildTimeOnly` in `src/checks/build-time.ts` names. Each entry names one layer and one exact
  path, for one platform, and gives its reason. Today every entry is for the `toolchain` layer:
  - the programs it copies from LLVM's release `bin/`, taken from the recipe's per-system
    `TOOLS` list, so that the list names only what the platform ships;
  - the eight `libclang_rt.{asan,lsan,rtsan,stats,tsan,tysan,ubsan_minimal,ubsan}_osx_dynamic.dylib`
    of the macOS release.

  These are LLVM's prebuilt release files, unchanged. They run only while code is built or tested,
  never ship in an application, and do not meet the platform's flags (no CET, fortify, stack
  protector or Control Flow Guard, depending on platform). Their guarantee is the release's OpenPGP
  signature (gpgv) and Sigstore bundle (`gh attestation verify`). The `verify-llvm` job checks both,
  for every file the run's toolchain jobs unpack, before any of them starts. Each toolchain job then
  checks its own files' sha256 and Sigstore bundle again before anything reads them.

  Everything else is checked in every layer, including the same paths in other layers and every
  toolchain file the list does not name, which is libLTO. The developer decided on 2026-12-10 that
  the check covers binaries that can ship in an application, and that the list names exact files.
  Revisit if the toolchain is ever built from source with the platform's flags.
- The relocation check (`src/checks/compiled-paths.ts`) refuses every string of an executable or
  shared library that names a path of the build machine, read both as 8-bit text and as UTF-16LE,
  the form in which Qt's `QStringLiteral` stores a string, except the exact strings that
  `COMPILED_PATH_EXCEPTIONS` in `src/checks/compiled-path-exceptions.ts` lists. Each entry names
  the whole string, with `{prefix}` for the build's prefix, one layer, the exact files that may
  hold it, and its reason; the build log names every string it lets through. Most entries are
  for gettext's `bin/msgen`, `bin/msgfilter`, `bin/msgfmt`, `bin/msgmerge` and `bin/xgettext` in
  the macOS base layer: the install prefix,
  the program directory, the locale directory, `lib`, `lib/gettext`, `share/gettext` and
  `share/gettext/styles` under the prefix. gettext is built with `--enable-relocatable`, so each
  is a key that the program replaces at run time with the directory it is installed in; gnulib's
  `relocatable.c` keeps the original string for that. The same string in another file, and any
  other string, is refused. libintl's locale directory reaches every program that links
  libintl: a later layer that ships one adds its exact files to the entry. Granted by the
  developer on 2026-12-11, and for the three programs added on 2027-01-02. Revisit if gettext gains a way to compile in no prefix. The others are
  for KConfig's `kconf_update` in the KDE layer: the prefix's `lib` on every system and, in
  Windows debug builds only, the program's own path, both held as UTF-16. The own path is used
  only by a KConfigCore function the program never calls. Every other link removes that
  function: on macOS the static Qt6::Core gives each program that links it function sections and
  `-dead_strip`, and a Windows release link optimises the whole
  program; only `/DEBUG` turns `/OPT:REF` off. An exception names the kinds of variant it is
  for. KConfig's CMake package names the program, so it ships, and KConfig has no option to
  leave it out; it updates the configuration of KDE's desktop programs, and no program linking
  the layer runs it. Granted by the developer on
  2026-12-16. Revisit if KConfig gains an option to leave the program out.
- The relocation check also reads the strings of a Mach-O file's load commands that hold a path or a
  name (`LC_RPATH`, `LC_LOAD_DYLIB` and its weak, re-export, lazy and upward forms, `LC_ID_DYLIB`,
  the dynamic linker, the umbrella and client names, `LC_DYLD_ENVIRONMENT`), which are in no
  section, so that a run path or an install name into the prefix is refused. It leaves out the
  sections that take no bytes in the file, Mach-O's zero-fill sections: `llvm-readobj --string-dump`
  prints a Mach-O zero-fill section from file offset 0, so the header and load commands were read as
  its strings, and only when the section was larger than their offset. Chosen by the developer on
  2026-12-19.
