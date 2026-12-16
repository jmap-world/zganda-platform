# zganda-platform

Builds the native libraries zganda depends on (Qt, the KDE libraries and what they need) from
pinned source, in GitHub Actions, on each platform's own native runner, and publishes them. The
scripts are TypeScript on Bun. `zganda` is a sibling repository whose conventions this one copies.

These rules apply to every change in this repository, whether a person or a coding agent makes
it. `AGENTS.md` is a symlink to this file.

## Where things are

- The design: [`docs/superpowers/specs/2026-12-09-zganda-platform-design.md`](docs/superpowers/specs/2026-12-09-zganda-platform-design.md).
- The plan: [`docs/superpowers/plans/2026-12-09-zganda-platform.md`](docs/superpowers/plans/2026-12-09-zganda-platform.md).
- `mise install` installs every tool at the version `mise.toml` pins, the one place a tool
  version is written. `just --list` names the recipes.
- **`just ci` is the gate**: `reuse workflows secrets scripts fmt-check test`. Run it before any
  claim that work is done, and read its output. Run recipes as `mise exec -- just <recipe>` where
  no mise shell hook is active.
- `just fmt` rewrites every formatted file.

## CRITICAL: Comments and pull requests stand alone

Code comments (in every file that is not Markdown) and pull request bodies must make sense on
their own, years later, without opening any other document.

- Never mention stages, plans, specs, spec sections, checkpoints, decisions, rulings, dates or
  task numbers in them. Comments are not a ledger: history and decisions go in Markdown only.
- Never mention the operator, the owner, the developer or any AI agent in comments. Code files
  read as files kept by experienced open source developers.
- A comment says why the code is as it is, in precise, simple, technical English that a
  non-native speaker understands. No made-up abstract words, no superlatives.
- Pull request bodies are brief and written as a human engineer would write them, with no
  elaborate tables or headers unless the pull request template asks for them.

## Rules

1. **No rule is relaxed by an agent.** Reshape the code. Never add an `allow`, `expect` or
   `disable` comment, a warning switch, an ignore file or an allowlist; never remove or weaken a
   lint, a warning or a tool. When reshaping fails, stop and report the rule, the code, why
   reshaping fails and the narrowest exclusion that would work. The developer decides; a grant
   lives in a tool's configuration with its reason.
2. **Adopt before writing, and adopt only with approval.** Use an established library or tool
   before writing one. No dependency or tool is adopted by an agent: the developer approves each
   one directly.
3. **Nothing private is logged or recorded:** no message content, addresses or credentials.
4. **Every file that can hold a comment starts with two lines** in its own comment syntax:

   ```text
   SPDX-License-Identifier: GPL-3.0-only
   SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>
   ```

   Markdown is CC-BY-4.0 through `REUSE.toml` and carries no header. Never ask the developer
   about licences.
5. **Branches.** Push freely to work branches (`work/<name>`). Never push to `main`: the
   builder's changes reach `main` only through a pull request the developer approves.
6. **Long-term maintainability comes first.** Renovate moves every dependency, and an upstream
   change should need as little human work as possible.
   - Minimise patches and custom code. Prefer an upstream option, then a recorded tolerance in
     `docs/REGISTER.md`, over a patch: every patch is a future Renovate bump that can break.
   - Trim dependency sets to what is actually needed, each with a one-line reason.
   - Don't overdo tests. Write no test that depends on timing, load, runner images or exact
     upstream output, or is otherwise likely to become flaky. Tests check behaviour, not how the
     code is written today.
7. **Release builds are performance-first.** Release keeps only the hardening that costs about
   1% or less and that Chrome, Firefox, Apple and the major Linux distributions ship in their
   release builds, and nothing beyond that. Flags are judged from known practice, not measured.

## Questions to the developer

Ask one question at a time, with its context. Never decide on the developer's behalf and list the
decision for correction.

## Subagents

A subagent runs on Sonnet (fact gathering and mechanical implementation) or on Opus (work that
needs judgement), at medium effort on either. Name the model in every launch: one left out
inherits the session's model. Never launch a Haiku or a Fable subagent.

## GitHub token for `just`

Recipes needing `GITHUB_TOKEN` (`workflows`, and so `ci`) get a read-only token from rbw through
the developer's fish `just` wrapper: run them as `fish -c 'just <recipe>'`, since agent shells are
not fish. It works only while rbw is unlocked. Never print or export the token.

## CRITICAL: Git Commit Message Format

**No other AI/LLM attribution in any format may appear in a git message.**

Linux-kernel style: a `subsystem: short description` subject under 75 characters in imperative
mood ("fix", not "fixed" or "fixes"), a blank line, then a body wrapped at ~75 columns saying
why the change is needed rather than only what it does.

These two lines MUST end EVERY body:

Developed-by: Aryan Ameri <github@aryan.ameri.coffee>
Assisted-by: Claude:<model>

No angle brackets in the trailer: e.g. `Assisted-by: Claude:claude-5.5-sonnet` for Claude Sonnet
5.5.

- Sign every commit (`git commit -S`).
- Write commit messages as if a human wrote them, and say why, not what.

## CRITICAL: No AI Attribution in Pull Requests

Pull request descriptions, PR and review comments, and issue text carry no AI/LLM attribution of
any kind: no "Generated with" footer, no "written by" line, nothing equivalent. The
`Assisted-by:` trailer in each commit message is the one record of LLM involvement.
