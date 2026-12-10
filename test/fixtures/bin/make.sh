#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds the ELF or Mach-O fixtures of the binary checks from hello.c: `hardened`, with every flag
# of the platform's release variant, and one `no-<check>` for each check, built without the flag
# that check looks for. Where the toolchain would turn the property on by default, the flag's
# opposite is added too, so that the fixture lacks it. build.txt records the compiler and every
# command line.
#
# The fixtures are not kept in the repository: they are the asset of a prerelease of it, which
# fixtures.toml names by URL and sha256, and `just setup` unpacks into build/fixtures/bin. To
# build them again:
#   1. Restore .github/workflows/fixtures.yml from the commit that removed it, set its push
#      trigger's branch, and push: it builds every set on its own runner (make.sh here, make.ps1
#      on Windows). Remove the workflow again once the release is published.
#   2. `gh run download <run id> -D <dir>`, then `bun test/fixtures/bin/pack.ts <dir> <archive>`.
#   3. `gh release create fixtures-binary-checks-<n+1> <archive> --prerelease --target <commit>`,
#      with the run's URL in the notes.
#   4. Set `version` and `sha256` in fixtures.toml, and copy each set's build.txt to
#      <format>.build.txt here.
#
# Usage: make.sh <flags directory written by prepare.ts> <output directory>
set -euo pipefail

flags_dir="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

while IFS= read -r line; do
  export "${line?}"
done <"$flags_dir/env.txt"
# macOS runs bash 3.2, which has no `mapfile`, and which treats an empty array as unset under
# `set -u`, hence the `${array[@]+...}` forms below.
cflags=()
while IFS= read -r line; do cflags+=("$line"); done <"$flags_dir/cflags.txt"
ldflags=()
while IFS= read -r line; do ldflags+=("$line"); done <"$flags_dir/ldflags.txt"

# Each removal: the check, the flag left out, and the flag added in its place, if any.
case "$(uname -s)-$(uname -m)" in
Linux-x86_64 | Linux-aarch64)
  removals=(
    "pie|-pie|-no-pie"
    "bind-now|-Wl,-z,now|-Wl,-z,lazy"
    "relro|-Wl,-z,relro|-Wl,-z,norelro"
    "nx-stack|-Wl,-z,noexecstack|-Wl,-z,execstack"
    "stack-protector|-fstack-protector-strong|-fno-stack-protector"
    "fortify|-D_FORTIFY_SOURCE=3|-U_FORTIFY_SOURCE"
  )
  if [[ "$(uname -m)" == x86_64 ]]; then
    removals+=("cet|-fcf-protection=full|-fcf-protection=none")
  else
    removals+=("bti-pac|-mbranch-protection=standard|-mbranch-protection=none")
  fi
  ;;
Darwin-arm64)
  # LLVM's clang finds the macOS SDK through SDKROOT; CMake passes it as CMAKE_OSX_SYSROOT.
  SDKROOT="$(xcrun --show-sdk-path)"
  export SDKROOT
  # ld64 makes every arm64 executable position independent and ignores `-no_pie`, so the pie
  # fixture is made below by clearing the flag in the header of the hardened one.
  removals=(
    "stack-protector|-fstack-protector-strong|-fno-stack-protector"
  )
  ;;
*)
  echo "make.sh: no fixtures for $(uname -s) on $(uname -m)" >&2
  exit 1
  ;;
esac

record="$out/build.txt"
{
  echo "variant: $(cat "$flags_dir/variant.txt")"
  echo "compiler: $CC"
  [[ -z "${SDKROOT:-}" ]] || echo "SDKROOT: $SDKROOT"
  "$CC" --version | head -n 1
  [[ ! -s "$flags_dir/crt.txt" ]] || cat "$flags_dir/crt.txt"
  # The C library and the start files a Linux fixture links come from these packages.
  if [[ "$(uname -s)" == Linux ]]; then
    echo "packages:"
    dpkg-query -W -f '  ${Package} ${Version}\n' libc6-dev libgcc-13-dev linux-libc-dev
  fi
  echo
} >"$record"

# Builds one fixture with the flags given, and records the command.
build() {
  local name="$1"
  shift
  local cmd=("$CC" "$@" -o "$out/$name")
  printf '%s:' "$name" >>"$record"
  printf ' %q' "${cmd[@]}" >>"$record"
  printf '\n\n' >>"$record"
  (cd "$here" && "${cmd[@]}")
}

build hardened "${cflags[@]}" hello.c "${ldflags[@]}"

for removal in "${removals[@]}"; do
  IFS='|' read -r check left added <<<"$removal"
  kept_c=()
  kept_ld=()
  for flag in "${cflags[@]}"; do
    [[ "$flag" == "$left" ]] || kept_c+=("$flag")
  done
  for flag in "${ldflags[@]}"; do
    [[ "$flag" == "$left" ]] || kept_ld+=("$flag")
  done
  if [[ -n "$left" && ${#kept_c[@]} -eq ${#cflags[@]} && ${#kept_ld[@]} -eq ${#ldflags[@]} ]]; then
    echo "make.sh: the variant's flags hold no $left, which the $check check looks for" >&2
    exit 1
  fi
  extra=()
  [[ -z "$added" ]] || extra=("$added")
  build "no-$check" ${kept_c[@]+"${kept_c[@]}"} ${extra[@]+"${extra[@]}"} hello.c \
    ${kept_ld[@]+"${kept_ld[@]}"}
done

# A program of this file alone, with branch protection, on which the reading of the BTI and PAC
# property is tested: glibc's start files carry no such property, so no other fixture has it.
if [[ "$(uname -s)-$(uname -m)" == Linux-aarch64 ]]; then
  build bti-start -O2 -mbranch-protection=standard -nostdlib -static -fuse-ld=lld bti-start.c
fi

# MH_PIE is bit 0x200000 of the little-endian flags word at offset 24 of a 64-bit Mach-O header,
# so it is bit 0x20 of the byte at offset 26. Clearing it breaks the code signature, which the
# checks do not read.
if [[ "$(uname -s)" == Darwin ]]; then
  cp "$out/hardened" "$out/no-pie"
  byte="$(od -An -tu1 -j26 -N1 "$out/no-pie" | tr -d ' ')"
  printf '%b' "\\$(printf '%03o' $((byte & ~0x20)))" | dd of="$out/no-pie" bs=1 seek=26 count=1 conv=notrunc 2>/dev/null
  printf 'no-pie: the hardened fixture with MH_PIE (0x200000) cleared in the header flags\n' >>"$record"
fi
