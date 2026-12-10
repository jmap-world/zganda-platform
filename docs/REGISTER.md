# Register

Gaps the platform accepts for now, each with what would close it. An entry is removed when its
cause is. The adoption stage carries these entries into zganda's `docs/REGISTER.md`.

## Accepted gaps

| Gap | Seen on | What is lost | What would close it |
| --- | --- | --- | --- |
| Linux arm64 binaries carry no BTI or PAC property. glibc 2.39's `Scrt1.o`, `crti.o` and `crtn.o`, as Ubuntu 24.04 ships them, are not BTI-marked, and lld gives the output the property only when every input has it (`-z bti-report=warning` names the three). Forcing it with `-z force-bti` would make the start files' indirect branch targets trap on BTI hardware. The code is still compiled with `-mbranch-protection=standard`, and the binary checks have no `bti-pac` check on Linux arm64 (developer's decision, 2026-12-10) | ubuntu:24.04 (glibc 2.39), LLVM 23.1.5 | The kernel does not enforce BTI landing pads or pointer authentication for our binaries, so that hardening against code-reuse attacks is not active on arm64 Linux | A Linux container past Ubuntu 24.04 whose glibc start files are BTI-marked: recheck when the container moves, then restore the `bti-pac` check |
