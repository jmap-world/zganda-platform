#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Downloads one LLVM release archive for Linux, verifies it against its sha256, its OpenPGP
# signature and its Sigstore bundle, unpacks it and reports what it holds: the C++ runtime
# archives (libc++, libc++abi, libunwind) and whether they are position independent, the
# sanitizer runtimes, and the sizes and times. Runs as root in an ubuntu:24.04 container.
# Usage: llvm-archive.sh <Linux-X64|Linux-ARM64> <sha256 of the .tar.zst>
set -euo pipefail

ASSET="$1"
SHA="$2"
VER=23.1.5
NAME="LLVM-${VER}-${ASSET}"
BASE="https://github.com/llvm/llvm-project/releases/download/llvmorg-${VER}"
WORK="${SPIKE_WORK:-$PWD/work}"
LOGDIR="${SPIKE_LOGS:-$PWD/logs}"
mkdir -p "$WORK" "$LOGDIR"

now() { date +%s; }
mark() { echo "TIMING $1 $(($(now) - $2))s"; }
disk() {
  echo "== disk: $1"
  df -h / "$WORK" /mnt 2>/dev/null || true
}

echo "== machine"
uname -a
nproc
grep -m1 'model name' /proc/cpuinfo || true
disk start

t=$(now)
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl zstd xz-utils file \
  gnupg libc6-dev binutils >/dev/null
mark apt "$t"

cd "$WORK"
t=$(now)
curl -fsSL --retry 5 -o "${NAME}.tar.zst" "${BASE}/${NAME}.tar.zst"
curl -fsSL --retry 5 -o "${NAME}.tar.zst.sig" "${BASE}/${NAME}.tar.zst.sig"
curl -fsSL --retry 5 -o "${NAME}.tar.zst.jsonl" "${BASE}/${NAME}.tar.zst.jsonl"
curl -fsSL --retry 5 -o release-keys.asc https://releases.llvm.org/release-keys.asc
mark download "$t"
ls -l "${NAME}".tar.zst*
echo "SIZE download $(stat -c %s "${NAME}.tar.zst") bytes"

echo "== sha256"
echo "${SHA}  ${NAME}.tar.zst" | sha256sum -c -

echo "== OpenPGP signature"
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
gpg --batch --quiet --import release-keys.asc
gpg --batch --list-packets "${NAME}.tar.zst.sig" || true
gpg --batch --verify "${NAME}.tar.zst.sig" "${NAME}.tar.zst" && echo "RESULT gpg-verify ok" || echo "RESULT gpg-verify FAILED"

case "$ASSET" in
Linux-X64) GH=amd64 GHSHA=1bbab1a7006c882dcfb729ea48dd592958b0a681b38da26692018f941955266d ;;
Linux-ARM64) GH=arm64 GHSHA=b661012cb007e5bb27ddc95946c1a4280d266f93af0c99cae7623b7480b72024 ;;
esac
curl -fsSL --retry 5 -o gh.tgz \
  "https://github.com/cli/cli/releases/download/v2.106.1/gh_2.106.1_linux_${GH}.tar.gz"
echo "${GHSHA}  gh.tgz" | sha256sum -c -
tar -xzf gh.tgz
export PATH="$WORK/gh_2.106.1_linux_${GH}/bin:$PATH"

echo "== Sigstore bundle"
head -c 200 "${NAME}.tar.zst.jsonl"
echo
if command -v gh >/dev/null 2>&1; then
  gh attestation verify "${NAME}.tar.zst" --repo llvm/llvm-project \
    --bundle "${NAME}.tar.zst.jsonl" \
    --signer-workflow llvm/llvm-project/.github/workflows/release-binaries.yml \
    && echo "RESULT gh-attestation-verify ok" || echo "RESULT gh-attestation-verify FAILED"
fi

t=$(now)
mkdir -p llvm
tar -C llvm --strip-components=1 -I 'zstd -d --long=31' -xf "${NAME}.tar.zst"
mark unpack "$t"
rm "${NAME}.tar.zst"
echo "SIZE unpacked $(du -sb llvm | cut -f1) bytes ($(du -sh llvm | cut -f1))"
du -sh llvm/* | sort -h
disk after-unpack

L="$WORK/llvm"
echo "== versions"
"$L/bin/clang" --version
echo "resource dir: $("$L/bin/clang" -print-resource-dir)"
echo "default target: $("$L/bin/clang" -print-target-triple)"
echo "runtime dir: $("$L/bin/clang" -print-runtime-dir)"

echo "== C++ runtime archives and shared objects"
find "$L/lib" -maxdepth 2 \( -name 'libc++*' -o -name 'libunwind*' \) -printf '%p %s\n' | sort
echo "== C++ headers"
ls -d "$L/include/c++/v1" 2>/dev/null && ls "$L/include/c++/v1" | head -5
find "$L/include" -maxdepth 3 -name '__config_site' -print

echo "== sanitizer and builtins runtimes in the resource directory"
RD=$("$L/bin/clang" -print-resource-dir)
find "$RD/lib" -type f | sed "s|$RD/||" | sort

TRIPLE_DIR=$(dirname "$(find "$L/lib" -maxdepth 2 -name 'libc++.a' | head -1)")
echo "C++ runtime directory: $TRIPLE_DIR"

echo "== archive members and position independence"
for a in libc++.a libc++abi.a libunwind.a; do
  f="$TRIPLE_DIR/$a"
  if [ ! -f "$f" ]; then
    echo "RESULT missing $a"
    continue
  fi
  n=$("$L/bin/llvm-ar" t "$f" | wc -l)
  echo "$a: $n members, $(stat -c %s "$f") bytes"
  tmp=$(mktemp -d)
  (cd "$tmp" && "$L/bin/llvm-ar" x "$f")
  file "$tmp"/* | awk -F: '{print $2}' | sort | uniq -c
  # Relocations that only code built without PIC carries: absolute 32-bit addresses on x86-64,
  # and absolute MOVW/MOVK address forms on AArch64.
  bad=$("$L/bin/llvm-readelf" -r "$tmp"/*.o 2>/dev/null |
    grep -cE 'R_X86_64_(32|32S|PC32 .* _GLOBAL_OFFSET|TPOFF32) |R_AARCH64_MOVW_UABS' || true)
  echo "$a: relocations that need non-PIC: $bad"
  "$L/bin/llvm-readelf" -r "$tmp"/*.o 2>/dev/null | awk '/R_(X86_64|AARCH64)_/ {print $3}' |
    sort | uniq -c | sort -rn | head -12
  # Control-flow protection marks (x86 IBT and SHSTK, AArch64 BTI and PAC) and stack protector
  # use, member by member: a final binary keeps a mark only when every object carries it.
  total=$(ls "$tmp"/*.o | wc -l)
  marked=$(for o in "$tmp"/*.o; do
    "$L/bin/llvm-readelf" -n "$o" 2>/dev/null | grep -qE 'IBT|SHSTK|BTI|PAC' && echo x || true
  done | wc -l)
  echo "$a: members with a control-flow protection note: $marked of $total"
  "$L/bin/llvm-readelf" -n "$tmp"/*.o 2>/dev/null | grep -E 'feature' | sort | uniq -c | head -5 || true
  ssp=$(for o in "$tmp"/*.o; do
    "$L/bin/llvm-nm" "$o" 2>/dev/null | grep -q '__stack_chk_fail' && echo x || true
  done | wc -l)
  echo "$a: members that call __stack_chk_fail: $ssp of $total"
  rm -rf "$tmp"
done

echo "== libc++'s __config_site: hardening and ABI settings"
find "$L/include" -name '__config_site' -exec grep -E 'HARDENING|ABI_VERSION|ABI_NAMESPACE|ASSERTION' {} +

echo "== link test 1: every member of the three archives into a shared object"
# A shared object is the strictest test of PIC: the linker refuses absolute relocations in one.
"$L/bin/ld.lld" -shared -o "$WORK/all.so" --whole-archive "$TRIPLE_DIR/libc++.a" \
  "$TRIPLE_DIR/libc++abi.a" "$TRIPLE_DIR/libunwind.a" --no-whole-archive \
  --allow-shlib-undefined --unresolved-symbols=ignore-all --no-dependent-libraries \
  && echo "RESULT shared-link ok" || echo "RESULT shared-link FAILED"

echo "== link test 2: a hardened PIE with libc++ linked statically"
cat >"$WORK/hello.cpp" <<'EOF'
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
int main() {
  std::vector<std::string> v{"libc++", "static"};
  try { throw std::runtime_error("unwinds"); } catch (const std::exception &e) { v.push_back(e.what()); }
  for (const auto &s : v) std::cout << s << '\n';
  return 0;
}
EOF
CXXFLAGS=(-O2 -fPIE -stdlib=libc++ -D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST
  -fstack-protector-strong -fstack-clash-protection -D_FORTIFY_SOURCE=3)
case "$ASSET" in
Linux-X64) CXXFLAGS+=(-fcf-protection=full) ;;
Linux-ARM64) CXXFLAGS+=(-mbranch-protection=standard) ;;
esac
LDFLAGS=(-fuse-ld=lld -pie -static-libstdc++ -rtlib=compiler-rt -unwindlib=libunwind
  -Wl,-z,relro,-z,now,-z,noexecstack -Wl,-Bstatic -lc++abi -lunwind -Wl,-Bdynamic)
if "$L/bin/clang++" "${CXXFLAGS[@]}" "$WORK/hello.cpp" -o "$WORK/hello" "${LDFLAGS[@]}" &&
  "$WORK/hello"; then
  echo "RESULT static-libcxx-pie ok"
  echo "-- dynamic dependencies:"
  readelf -d "$WORK/hello" | grep -E 'NEEDED|FLAGS'
  readelf -h "$WORK/hello" | grep Type
  echo "-- the executable's GNU property note:"
  readelf -n "$WORK/hello" | grep -A3 'GNU_PROPERTY' || echo "(none)"
else
  echo "RESULT static-libcxx-pie FAILED"
fi

echo "== link test 3: an ASan program against the static libc++"
"$L/bin/clang++" -O1 -g -fsanitize=address -stdlib=libc++ "$WORK/hello.cpp" -o "$WORK/hello-asan" \
  -fuse-ld=lld -static-libstdc++ -rtlib=compiler-rt -unwindlib=libunwind \
  -Wl,-Bstatic -lc++abi -lunwind -Wl,-Bdynamic \
  && "$WORK/hello-asan" && echo "RESULT asan-static-libcxx ok" || echo "RESULT asan-static-libcxx FAILED"

disk end
echo "DONE"
