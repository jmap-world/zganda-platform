# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Shared by the media spike's scripts: the work directories, the toolchain for each system, the
# download check, and the measurement of each heavy step's wall time and disk use.

set -euo pipefail

: "${RUNNER_LABEL:?RUNNER_LABEL must name the runner}"
W="${SPIKE_WORK:-$PWD/work}"
# GNU tar reads C:/x as a remote host; the shell works with /c/x, the tools get C:/x.
if command -v cygpath >/dev/null; then W="$(cygpath -u "$W")"; fi
PREFIX="$W/prefix"
LOGS="$PWD/logs"
RESULTS="$LOGS/results.tsv"
mkdir -p "$W" "$LOGS" "$W/dl"

QT_VERSION=6.12.1
QT_BASE_URL="https://download.qt.io/official_releases/qt/6.12/$QT_VERSION/submodules"
QTWEBENGINE_VERSION=6.140.0
QTWEBENGINE_URL="https://download.qt.io/official_releases/qtwebengine/6.140/$QTWEBENGINE_VERSION/src/qtwebengine-everywhere-src-$QTWEBENGINE_VERSION.tar.xz"
QTWEBENGINE_SHA256=82352854a1d01dfe6abeefaf023554e4722c1d7df48ba3ce0078f6c0a9c7e1a3
FFMPEG_VERSION=9.0.3
FFMPEG_SHA256=ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da
LLVM_VERSION=23.1.5

case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=macos ;;
  MINGW* | MSYS* | CYGWIN*) OS=windows ;;
  *) echo "unknown system $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) ARCH="$(uname -m)" ;;
esac
# Git Bash on Windows on Arm runs as an x64 process under emulation; the hardware is arm64.
if [ "$OS" = windows ] && [ "${PROCESSOR_ARCHITECTURE:-}" = ARM64 ]; then ARCH=arm64; fi
if [ "$OS" = windows ] && [ "${PROCESSOR_IDENTIFIER:-}" != "${PROCESSOR_IDENTIFIER#ARMv8}" ]; then ARCH=arm64; fi

nproc_() {
  case "$OS" in
    macos) sysctl -n hw.ncpu ;;
    windows) echo "${NUMBER_OF_PROCESSORS:-4}" ;;
    *) nproc ;;
  esac
}
JOBS="$(nproc_)"

sha256_() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# Downloads a file once into $W/dl and checks it against a sha256, which is either given or read
# from the .sha256 file Qt publishes beside each tarball.
fetch() {
  local url="$1" sum="${2:-}" out="$W/dl/${1##*/}"
  if [ ! -f "$out" ]; then
    curl -fsSL --retry 5 -o "$out.part" "$url"
    mv "$out.part" "$out"
  fi
  if [ -z "$sum" ]; then sum="$(curl -fsSL --retry 5 "$url.sha256" | cut -d' ' -f1)"; fi
  local got
  got="$(sha256_ "$out")"
  if [ "$got" != "$sum" ]; then echo "checksum mismatch for $url: $got != $sum" >&2; exit 1; fi
  echo "fetched $url sha256=$got" >>"$LOGS/sources.txt"
  echo "$out"
}

used_kb() { df -Pk "$W" | awk 'NR==2 {print $3}'; }
avail_kb() { df -Pk "$W" | awk 'NR==2 {print $4}'; }

disk_report() {
  {
    echo "== disk at $1 on $RUNNER_LABEL"
    df -hP 2>/dev/null || true
    for d in /mnt /__w /home/runner "$W"; do [ -d "$d" ] && df -hP "$d" 2>/dev/null | tail -1 | sed "s|^|$d: |"; done
  } >>"$LOGS/disk.txt" 2>&1 || true
}

# Runs one heavy step, recording its wall time, the disk in use before and after it and the peak
# disk use while it ran, sampled every ten seconds.
measure() {
  local name="$1"; shift
  local before peakfile start rc=0
  before="$(used_kb)"
  peakfile="$W/.peak-$name"
  echo "$before" >"$peakfile"
  (
    while :; do
      u="$(used_kb)"; p="$(cat "$peakfile" 2>/dev/null || echo 0)"
      [ "$u" -gt "$p" ] && echo "$u" >"$peakfile"
      sleep 10
    done
  ) &
  local sampler=$!
  start="$(date +%s)"
  # Run in the background and waited for, so that errexit stays on inside the step.
  "$@" >"$LOGS/$name.log" 2>&1 &
  wait "$!" || rc=$?
  local end after peak
  end="$(date +%s)"
  kill "$sampler" 2>/dev/null || true
  wait "$sampler" 2>/dev/null || true
  after="$(used_kb)"
  peak="$(cat "$peakfile")"
  [ "$after" -gt "$peak" ] && peak="$after"
  printf '%s\t%s\t%s\t%d\t%d\t%d\t%d\t%d\n' "$RUNNER_LABEL" "$name" "$rc" "$((end - start))" \
    "$((before / 1024))" "$((after / 1024))" "$((peak / 1024))" "$(((peak - before) / 1024))" >>"$RESULTS"
  echo "step $name: exit $rc, $((end - start)) s, peak growth $(((peak - before) / 1024)) MiB"
  if [ "$rc" -ne 0 ]; then
    echo "---- last 150 lines of $name.log ----"
    tail -n 150 "$LOGS/$name.log"
  fi
  return "$rc"
}

[ -f "$RESULTS" ] || printf 'runner\tstep\texit\tseconds\tused_before_mib\tused_after_mib\tpeak_used_mib\tpeak_growth_mib\n' >"$RESULTS"

# The toolchain: LLVM's release build on Linux and macOS, MSVC from the job's environment on
# Windows. On Linux, LLVM's libc++ is linked statically.
LLVM="$W/llvm"
setup_toolchain() {
  case "$OS" in
    linux | macos)
      if [ ! -x "$LLVM/bin/clang" ]; then
        local plat
        case "$OS-$ARCH" in
          linux-x64) plat=Linux-X64 ;;
          linux-arm64) plat=Linux-ARM64 ;;
          macos-arm64) plat=macOS-ARM64 ;;
        esac
        local name="LLVM-$LLVM_VERSION-$plat.tar.zst"
        local url="https://github.com/llvm/llvm-project/releases/download/llvmorg-$LLVM_VERSION/$name"
        local sum
        case "$plat" in
          Linux-X64) sum=c3107384835f788768f614db610e87fba7077f125ca950eb02a78bab0a308065 ;;
          Linux-ARM64) sum=830ceb70edf63849ce66e97bf85310a3bf2bdd04c860a9f2fa4ef1560e290cef ;;
          macOS-ARM64) sum=503de30ef90311e0b143623801b19af2250adac6d69faed65ad0051170202e3b ;;
        esac
        command -v zstd >/dev/null || { [ "$OS" = macos ] && brew install zstd; }
        local f
        f="$(fetch "$url" "$sum")"
        mkdir -p "$LLVM"
        # Only the compiler, the linker, the archive tools, the resource directory, libc++ and
        # libclang (which QtPdf's configure looks for); the whole archive unpacks to over 11 GB.
        local top="LLVM-$LLVM_VERSION-$plat" members=()
        local b
        for b in clang clang++ clang-23 clang-cpp lld ld.lld ld64.lld llvm-ar llvm-ranlib llvm-nm \
          llvm-config llvm-objcopy llvm-strip llvm-readelf llvm-readobj llvm-lib llvm-dlltool; do
          members+=("$top/bin/$b")
        done
        members+=("$top/lib/clang/*" "$top/lib/libclang.*")
        if [ "$OS" = linux ]; then
          members+=("$top/include/c++/*" "$top/lib/*-unknown-linux-gnu/*" "$top/include/*-unknown-linux-gnu/*")
          zstd -dc --long=31 "$f" | tar -x -C "$LLVM" --strip-components=1 --wildcards --ignore-failed-read "${members[@]}" || true
        else
          zstd -dc --long=31 "$f" | tar -x -f - -C "$LLVM" --strip-components=1 "${members[@]}" || true
        fi
        [ -x "$LLVM/bin/clang" ] || { echo "clang missing after extraction" >&2; exit 1; }
        find "$LLVM/bin" -maxdepth 1 >>"$LOGS/llvm.txt"
        rm -f "$f"
        du -sh "$LLVM" >>"$LOGS/llvm.txt"
      fi
      export PATH="$LLVM/bin:$PATH"
      export CC="$LLVM/bin/clang" CXX="$LLVM/bin/clang++"
      "$CC" --version | head -1 >>"$LOGS/toolchain.txt"
      ;;
    windows)
      command -v cl >/dev/null || { echo "cl is not on PATH; the MSVC environment is missing" >&2; exit 1; }
      export CC=cl CXX=cl
      { cl 2>&1 | head -1; echo "VCToolsVersion=${VCToolsVersion:-}"; echo "WindowsSDKVersion=${WindowsSDKVersion:-}"; } >>"$LOGS/toolchain.txt"
      ;;
  esac
  if [ "$OS" = linux ]; then
    local triple libdir
    triple="$("$CC" -print-target-triple)"
    libdir="$LLVM/lib/$triple"
    ls "$libdir" >>"$LOGS/toolchain.txt"
    # Host tools Qt builds and runs during its build link libc++ statically too; the search path
    # is only a safety net for any that pick up the shared library.
    export LD_LIBRARY_PATH="$libdir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    # libc++, libc++abi and libunwind are linked statically; glibc stays shared.
    local ld="-fuse-ld=lld -stdlib=libc++ -static-libstdc++ -rtlib=compiler-rt -unwindlib=libunwind -static-libgcc -Wl,-Bstatic -lc++abi -Wl,-Bdynamic"
    LIBCXX_ARGS=(
      "-DFEATURE_stdlib_libcpp=ON"
      "-DFEATURE_use_lld_linker=ON"
      "-DCMAKE_EXE_LINKER_FLAGS=$ld"
      "-DCMAKE_SHARED_LINKER_FLAGS=$ld"
      "-DCMAKE_MODULE_LINKER_FLAGS=$ld"
      "-DCMAKE_AR=$LLVM/bin/llvm-ar"
      "-DCMAKE_RANLIB=$LLVM/bin/llvm-ranlib"
    )
  else
    LIBCXX_ARGS=()
  fi
  if [ "$OS" = macos ]; then
    # LLVM's own libc++ headers are left out of the unpacked toolchain: with them, clang compiles
    # against a newer libc++ than the system's, and links fail on symbols the system lacks.
    LIBCXX_ARGS=(-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0)
    export MACOSX_DEPLOYMENT_TARGET=15.0
    xcode-select -p >>"$LOGS/toolchain.txt"
    xcrun --show-sdk-version >>"$LOGS/toolchain.txt"
  fi
}

# Paths as the tools on this system write them; on Windows, CMake writes C:/x/y.
native_path() {
  if [ "$OS" = windows ]; then cygpath -m "$1"; else echo "$1"; fi
}

cmake_common() {
  echo -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    "-DCMAKE_INSTALL_PREFIX=$(native_path "$PREFIX")" "-DCMAKE_PREFIX_PATH=$(native_path "$PREFIX")" \
    -DQT_BUILD_EXAMPLES=OFF -DQT_BUILD_TESTS=OFF -DQT_GENERATE_SBOM=OFF
}
