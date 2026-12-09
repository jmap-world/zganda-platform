#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Installs pinned CMake and Ninja and, on macOS and Linux, the LLVM release build into $TOOLS,
# each checked against its sha256, and adds them to $GITHUB_PATH. LLVM is unpacked in part:
# the compilers, lld, the archiver, clang's resource directory and, on Linux, libc++.

set -euo pipefail
: "${TOOLS:?}"
mkdir -p "$TOOLS"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) cm=cmake-4.5.1-macos-universal.tar.gz; cms=e1fb288543e4eb2a410e385ecebc64323bda51f0205782f2b094ccd5d572ca2d
    nj=ninja-mac.zip; njs=c99048673aa765960a99cf10c6ddb9f1fad506099ff0a0e137ad8960a88f321b
    llvm=LLVM-23.1.5-macOS-ARM64; llvms=503de30ef90311e0b143623801b19af2250adac6d69faed65ad0051170202e3b ;;
  Linux-x86_64) cm=cmake-4.5.1-linux-x86_64.tar.gz; cms=83b71181fb62b4fe8f26067a9321448572e7a43bd04ff6c7f54a24c33698f16d
    nj=ninja-linux.zip; njs=5749cbc4e668273514150a80e387a957f933c6ed3f5f11e03fb30955e2bbead6
    llvm=LLVM-23.1.5-Linux-X64; llvms=c3107384835f788768f614db610e87fba7077f125ca950eb02a78bab0a308065 ;;
  MINGW*-x86_64 | MSYS*-x86_64) cm=cmake-4.5.1-windows-x86_64.zip; cms=bfe6eadb245dc8213e0d3feea316b520cb2aae92f5667ffd76059ba6b05c430c
    nj=ninja-win.zip; njs=07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65; llvm= ;;
  MINGW*-aarch64 | MSYS*-aarch64 | MINGW*-arm64 | MSYS*-arm64) cm=cmake-4.5.1-windows-arm64.zip; cms=6782f11382941bb85c406eb3bd32a702222d8956535ae9cec5ee77395be2cc78
    nj=ninja-winarm64.zip; njs=e52f0bdef9dfb1003229dbd6508a508c4073fd017247002adc66e5e806cb0391; llvm= ;;
  *) echo "no tools for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

sum() { if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }
get() {
  local url="$1" sha="$2" file="$TOOLS/${1##*/}"
  [ -f "$file" ] || curl -fsSL --retry 5 -o "$file" "$url"
  [ "$(sum "$file")" = "$sha" ] || { echo "sha256 mismatch: $file" >&2; exit 1; }
  printf '%s' "$file"
}

f="$(get "https://github.com/Kitware/CMake/releases/download/v4.5.1/$cm" "$cms")"
case "$cm" in
  *.zip) unzip -q -o "$f" -d "$TOOLS" ;;
  *) tar -xzf "$f" -C "$TOOLS" ;;
esac
rm -f "$f"
cmdir="$(find "$TOOLS" -maxdepth 4 -type d -path '*cmake-4.5.1*' -name bin | head -1)"
f="$(get "https://github.com/ninja-build/ninja/releases/download/v1.13.2/$nj" "$njs")"
mkdir -p "$TOOLS/ninja" && unzip -q -o "$f" -d "$TOOLS/ninja" && rm -f "$f"

paths=("$cmdir" "$TOOLS/ninja")
if [ -n "$llvm" ]; then
  f="$(get "https://github.com/llvm/llvm-project/releases/download/llvmorg-23.1.5/$llvm.tar.zst" "$llvms")"
  start=$(date +%s)
  if [ "$(uname -s)" = Darwin ]; then
    zstd -dc --long=31 "$f" | tar -xf - -C "$TOOLS" "$llvm/bin/clang*" "$llvm/bin/ld64.lld" "$llvm/bin/lld" \
      "$llvm/bin/llvm-ar" "$llvm/bin/llvm-ranlib" "$llvm/bin/llvm-nm" "$llvm/lib/clang"
  else
    zstd -dc --long=31 "$f" | tar -xf - -C "$TOOLS" --wildcards "$llvm/bin/clang*" "$llvm/bin/ld.lld" \
      "$llvm/bin/lld" "$llvm/bin/llvm-ar" "$llvm/bin/llvm-ranlib" "$llvm/bin/llvm-nm" \
      "$llvm/lib/clang" "$llvm/include/c++" "$llvm/include/*-unknown-linux-gnu" \
      "$llvm/lib/*-unknown-linux-gnu"
  fi
  rm -f "$f"
  echo "TIMING llvm-unpack seconds=$(($(date +%s) - start)) size_mb=$(du -sm "$TOOLS/$llvm" | awk '{print $1}')"
  find "$TOOLS/$llvm/lib" -maxdepth 2 -name 'libc++*' -o -maxdepth 2 -name 'libunwind*' | sort || true
  paths=("$TOOLS/$llvm/bin" "${paths[@]}")
fi
for p in "${paths[@]}"; do
  if [ -n "${GITHUB_PATH:-}" ]; then
    if command -v cygpath >/dev/null; then cygpath -w "$p" >>"$GITHUB_PATH"; else echo "$p" >>"$GITHUB_PATH"; fi
  fi
  echo "tool path: $p"
done
