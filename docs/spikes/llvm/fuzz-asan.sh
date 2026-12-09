#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds a small C++ archive with LLVM's release clang and AddressSanitizer, links it into a
# cargo-fuzz target built by the dated nightly, and runs the target on an input that makes the
# C++ code read past a heap array. Each variant prints whether it linked, whether it ran and
# whether AddressSanitizer reported the read inside the C++ code. Runs as root in an
# ubuntu:24.04 container on Linux x64.
# Usage: fuzz-asan.sh <path to spikes/fuzz-asan> <sha256 of LLVM-23.1.5-Linux-X64.tar.zst>
set -euo pipefail

SRC=$(cd "$1" && pwd)
SHA="$2"
VER=23.1.5
NIGHTLY=nightly-2026-12-05
CARGO_FUZZ=0.13.2
WORK="${SPIKE_WORK:-$PWD/work}"
mkdir -p "$WORK"

now() { date +%s; }
mark() { echo "TIMING $1 $(($(now) - $2))s"; }

df -h / "$WORK"
t=$(now)
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl zstd xz-utils file \
  build-essential git >/dev/null
mark apt "$t"

cd "$WORK"
t=$(now)
curl -fsSL --retry 5 -o llvm.tar.zst \
  "https://github.com/llvm/llvm-project/releases/download/llvmorg-${VER}/LLVM-${VER}-Linux-X64.tar.zst"
echo "${SHA}  llvm.tar.zst" | sha256sum -c -
mkdir -p llvm
tar -C llvm --strip-components=1 -I 'zstd -d --long=31' -xf llvm.tar.zst
rm llvm.tar.zst
mark llvm "$t"
L="$WORK/llvm"
LIBCXX_DIR=$(dirname "$(find "$L/lib" -maxdepth 2 -name 'libc++.a' | head -1)")
export LIBCXX_DIR
echo "libc++ directory: $LIBCXX_DIR"

t=$(now)
curl -fsSL --retry 5 -o rustup-init \
  https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
curl -fsSL --retry 5 -o rustup-init.sha256 \
  https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init.sha256
echo "$(cut -d' ' -f1 rustup-init.sha256)  rustup-init" | sha256sum -c -
chmod +x rustup-init
./rustup-init -y -q --profile minimal --default-toolchain "$NIGHTLY" --no-modify-path
export PATH="$HOME/.cargo/bin:$PATH"
rustc -vV
mark rustup "$t"

t=$(now)
cargo install -q --locked cargo-fuzz --version "$CARGO_FUZZ"
mark cargo-fuzz "$t"

echo "== the ASan runtime rustc links"
find "$(rustc --print sysroot)" -name '*asan*' -printf '%p %s\n'

export ASAN_SYMBOLIZER_PATH="$L/bin/llvm-symbolizer"
mkdir -p "$WORK/inputs/seed"
printf 'OOB!' >"$WORK/inputs/crash"
printf 'hello' >"$WORK/inputs/seed/one"

# build_archive <name> <extra clang flags...>: builds liboob.a under $WORK/lib-<name>.
build_archive() {
  local name="$1"
  shift
  local dir="$WORK/lib-$name"
  mkdir -p "$dir"
  "$L/bin/clang++" -c -O1 -g -fno-omit-frame-pointer -fsanitize=address -stdlib=libc++ -fPIC \
    "$@" "$SRC/cxx/oob.cpp" -o "$dir/oob.o"
  "$L/bin/llvm-ar" rcs "$dir/liboob.a" "$dir/oob.o"
  file "$dir/oob.o"
}

# variant <name> <archive name> <linker: system|llvm> <fuzz seconds>
variant() {
  local name="$1" archive="$2" linker="$3" secs="$4"
  echo
  echo "=================== variant $name: archive $archive, linker $linker"
  local proj="$WORK/proj-$name"
  rm -rf "$proj"
  cp -r "$SRC" "$proj"
  export OOB_LIB_DIR="$WORK/lib-$archive"
  local -a envs=()
  if [ "$linker" = llvm ]; then
    envs=(CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER="$L/bin/clang"
      RUSTFLAGS="-Clink-arg=-fuse-ld=lld")
  fi
  local t
  t=$(now)
  if (cd "$proj" && env "${envs[@]}" cargo fuzz build oob); then
    echo "RESULT $name link ok"
  else
    echo "RESULT $name link FAILED"
    return 0
  fi
  mark "build-$name" "$t"
  local bin="$proj/fuzz/target/x86_64-unknown-linux-gnu/release/oob"
  readelf -d "$bin" | grep NEEDED || true
  nm "$bin" | grep -cE ' T __asan_init$| T __asan_version_mismatch_check' || true

  # A short fuzzing run from a benign seed: shows the target runs.
  local log="$WORK/fuzz-$name.log"
  set +e
  (cd "$proj" && env "${envs[@]}" cargo fuzz run oob "$WORK/inputs/seed" -- \
    -max_total_time="$secs" -seed=1) >"$log" 2>&1
  local rc=$?
  set -e
  tail -15 "$log"
  echo "RESULT $name fuzz-run exit $rc"

  # The crashing input: AddressSanitizer must report the read in oob.cpp.
  log="$WORK/crash-$name.log"
  set +e
  (cd "$proj" && env "${envs[@]}" cargo fuzz run oob "$WORK/inputs/crash") >"$log" 2>&1
  rc=$?
  set -e
  sed -n '/ERROR: AddressSanitizer/,/SUMMARY/p' "$log" | head -40
  echo "RESULT $name crash-run exit $rc"
  if grep -q 'ERROR: AddressSanitizer: heap-buffer-overflow' "$log" &&
    grep -qE '#0 .* in .*read_past_end.*/oob\.cpp:[0-9]+' "$log"; then
    echo "RESULT $name asan-report-in-cxx ok"
  else
    echo "RESULT $name asan-report-in-cxx FAILED"
    tail -40 "$log"
  fi
}

build_archive obj
build_archive thinlto -flto=thin
build_archive cov -fsanitize=fuzzer-no-link

variant A obj system 5
variant B obj llvm 5
variant C thinlto llvm 5
variant D cov llvm 20

df -h / "$WORK"
du -sh "$WORK"/* | sort -h | tail
echo DONE
