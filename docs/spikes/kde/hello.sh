#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds and runs, against the static prefix, the C++-only control program and then the Rust
# program, each opening the Kirigami window offscreen. Pictures and logs go to $WORK/out.
# Inputs beyond lib.sh's: CARGO (the cargo command), CARGO_FEATURES (optional).

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT="$WORK/out"
mkdir -p "$OUT"
export QT_QPA_PLATFORM=offscreen
# plasma-integration's theme, linked in on Linux.
if [ "$HOST_OS" = linux ]; then export QT_QPA_PLATFORMTHEME=kde; fi
export HELLO_PREFIX="$(native "$PREFIX")"
if [ "$HOST_OS" = windows ]; then
  export QMAKE="$(native "$PREFIX/bin/qmake.exe")"
  EXE=.exe
  # The offscreen platform reads fonts with FreeType from one directory, by default inside the
  # Qt prefix, and finds none there on Windows.
  export QT_QPA_FONTDIR="C:/Windows/Fonts"
else
  export QMAKE="$PREFIX/bin/qmake"
  EXE=
fi

control() {
  local dir="$WORK/build/control" extra=()
  if [ "$HOST_OS" = windows ]; then extra+=(-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded); fi
  if [ "$HOST_OS" = macos ]; then extra+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0); fi
  local more=()
  read -r -a more <<<"${HELLO_CMAKE_ARGS:-}"
  extra+=(${more[@]+"${more[@]}"})
  cmake -S "$(native "$SPIKE/hello/probe")" -B "$(native "$dir")" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release "-DCMAKE_PREFIX_PATH=$(native "$PREFIX")" ${extra[@]+"${extra[@]}"}
  cmake --build "$(native "$dir")" --target control
  ls -l "$dir/control$EXE"
}

run_control() {
  HELLO_SCREENSHOT="$(native "$OUT/control.png")" "$WORK/build/control/control$EXE" >"$OUT/control.log" 2>&1 || { cat "$OUT/control.log"; return 1; }
  cat "$OUT/control.log"
}

rust() {
  local target="$WORK/build/cargo"
  local features=()
  if [ -n "${CARGO_FEATURES:-}" ]; then features=(--features "$CARGO_FEATURES"); fi
  local status=0
  (cd "$SPIKE/hello" && ${CARGO:-cargo} build --release --target-dir "$(native "$target")" \
    ${features[@]+"${features[@]}"} -vv) >"$OUT/cargo.log" 2>&1 || status=$?
  grep -v '^\[hello-kde [^]]*\] cargo::rustc-link-arg' "$OUT/cargo.log" | tail -300
  find "$target/release/build" -name link-fragments.txt -exec cp {} "$OUT/link-fragments.txt" \; || true
  ls -l "$target/release/hello-kde$EXE"
  return "$status"
}

run_rust() {
  HELLO_SCREENSHOT="$(native "$OUT/rust.png")" "$WORK/build/cargo/release/hello-kde$EXE" >"$OUT/rust.log" 2>&1 || { cat "$OUT/rust.log"; return 1; }
  cat "$OUT/rust.log"
}

rc=0
step hello-control-build control || rc=1
if [ "$rc" = 0 ]; then step hello-control-run run_control || rc=2; fi
step hello-rust-build rust || { rc=3; }
if [ -x "$WORK/build/cargo/release/hello-kde$EXE" ]; then
  step hello-rust-run run_rust || rc=4
  ls -l "$WORK/build/cargo/release/hello-kde$EXE" >"$OUT/binary-size.txt"
fi
# The same program with CXX-Qt's link_qt_object_files on as well: CXX-Qt then also links the
# objects Qt's module .prl files name, which the probe's link line already carries.
objfiles() {
  local status=0
  (cd "$SPIKE/hello" && ${CARGO:-cargo} build --release --features link_qt_object_files \
    --target-dir "$(native "$WORK/build/cargo-objfiles")") >"$OUT/cargo-objfiles.log" 2>&1 || status=$?
  grep -E -i 'duplicate symbol|error' "$OUT/cargo-objfiles.log" | sort | uniq -c | sort -rn | head -20
  echo "link_qt_object_files build status=$status"
  if [ "$status" = 0 ]; then
    HELLO_SCREENSHOT="$(native "$OUT/rust-objfiles.png")" "$WORK/build/cargo-objfiles/release/hello-kde$EXE" \
      >"$OUT/rust-objfiles.log" 2>&1 && echo "link_qt_object_files run: ok" || echo "link_qt_object_files run: failed"
  fi
}
step hello-rust-objfiles objfiles || true
exit "$rc"
