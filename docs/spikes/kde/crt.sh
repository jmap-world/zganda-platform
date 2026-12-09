#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Windows only: links a CXX-Qt program against the static Qt built with Qt's hybrid C runtime
# option, three ways, and records for each whether it links, whether it runs and which DLLs it
# imports:
#   md     - Rust's default (/MD objects, the dynamic VC runtime);
#   mt     - +crt-static (/MT objects, the VC runtime and the Universal CRT both static);
#   hybrid - +crt-static, with the static Universal CRT swapped for the system's.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT="$WORK/out/crt"
mkdir -p "$OUT"
export QMAKE="$(native "$PREFIX/bin/qmake.exe")"

variant() {
  local name="$1" flags="$2" status=0
  local target="$WORK/build/crt-$name"
  (cd "$SPIKE/crt" && RUSTFLAGS="$flags" ${CARGO:-cargo} build --release \
    --target-dir "$(native "$target")" -vv) >"$OUT/$name-build.log" 2>&1 || status=$?
  echo "variant=$name rustflags='$flags' build-status=$status" | tee -a "$OUT/summary.txt"
  # Each distinct linker error once, with how often it occurs; runtime mismatches are folded into
  # one line per pair of values.
  grep -oE '(fatal )?error LNK[0-9]{4}: .{0,240}' "$OUT/$name-build.log" |
    sed -E "s/^(error LNK2038: mismatch detected for 'RuntimeLibrary'): (value '[A-Za-z_]+' doesn't match value '[A-Za-z_]+').*/\1: \2/" |
    sed -E 's/ in [^ ]+\.(obj|o|lib)\)?$//' | sort | uniq -c | sort -rn | head -30 | tee -a "$OUT/summary.txt" || true
  grep -E '^error|^warning: unused' "$OUT/$name-build.log" | sort -u | head -10 | tee -a "$OUT/summary.txt" || true
  local exe="$target/release/crt-probe.exe"
  if [ -f "$exe" ]; then
    local run=0
    "$exe" >"$OUT/$name-run.log" 2>&1 || run=$?
    echo "variant=$name run-status=$run" | tee -a "$OUT/summary.txt"
    cat "$OUT/$name-run.log" | tee -a "$OUT/summary.txt"
    # Dash options: Git's bash rewrites an argument such as /nologo into a Windows path.
    dumpbin -nologo -dependents "$(native "$exe")" >"$OUT/$name-dependents.txt" 2>&1 || true
    grep -i '\.dll' "$OUT/$name-dependents.txt" | tee -a "$OUT/summary.txt" || true
    ls -l "$exe" | tee -a "$OUT/summary.txt"
  fi
  return 0
}

step crt-md variant md ""
step crt-mt variant mt "-C target-feature=+crt-static"
step crt-hybrid variant hybrid \
  "-C target-feature=+crt-static -C link-arg=/NODEFAULTLIB:libucrt.lib -C link-arg=/DEFAULTLIB:ucrt.lib"
# What Qt's own static libraries record as their runtime.
dumpbin -nologo -directives "$(native "$PREFIX/lib/Qt6Core.lib")" >"$OUT/qt6core-directives-full.txt" 2>&1 || true
grep -i -E 'defaultlib|failifmismatch' "$OUT/qt6core-directives-full.txt" | sort | uniq -c | tee "$OUT/qt6core-directives.txt" || true
head -20 "$OUT/qt6core-directives-full.txt"
cat "$OUT/summary.txt"
