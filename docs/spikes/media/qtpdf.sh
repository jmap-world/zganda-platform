#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds QtPdf alone, statically, from the qtwebengine release tarball, against the static Qt in
# $PREFIX, then links and runs a program that opens and renders a PDF with it.

source "$(dirname "$0")/common.sh"
HERE="$(cd "$(dirname "$0")" && pwd)"
setup_toolchain
disk_report start
if [ "$OS" = linux ]; then
  # Qt builds gn as a separate project, through a script that ignores CXXFLAGS and LDFLAGS and
  # is given only the compiler. A configuration file beside clang++ makes LLVM's libc++, linked
  # statically, the default for every C++ compile and link, gn's included.
  cat >"$LLVM/bin/clang++.cfg" <<'CFG'
-stdlib=libc++
--start-no-unused-arguments
-fuse-ld=lld -rtlib=compiler-rt -unwindlib=libunwind -static-libstdc++ -static-libgcc
-Wl,-Bstatic -lc++abi -Wl,-Bdynamic
--end-no-unused-arguments
CFG
fi

{
  echo "node: $(command -v node || echo none) $(node --version 2>/dev/null || true)"
  echo "python: $(command -v python3 || command -v python) $(python3 --version 2>&1 || python --version 2>&1)"
  echo "html5lib: $(python3 -c 'import html5lib; print(html5lib.__version__)' 2>&1 | tail -1)"
  echo "gperf: $(command -v gperf || echo none) bison: $(command -v bison || echo none) flex: $(command -v flex || echo none)"
  echo "cmake: $(cmake --version | head -1) ninja: $(ninja --version)"
} >>"$LOGS/qtpdf-tools.txt" 2>&1
cat "$LOGS/qtpdf-tools.txt"

SRC="$W/src/qtwebengine"
unpack() {
  local f
  f="$(fetch "$QTWEBENGINE_URL" "$QTWEBENGINE_SHA256")"
  rm -rf "$SRC"
  mkdir -p "$W/src"
  tar -xJf "$f" -C "$W/src"
  mv "$W/src/qtwebengine-everywhere-src-$QTWEBENGINE_VERSION" "$SRC"
  du -sh "$SRC" >>"$LOGS/sizes.txt"
  rm -f "$f"
}

# $1 names the attempt; the rest are extra CMake options.
build_pdf() {
  local name="$1"; shift
  if [ "$OS" = windows ]; then
    # QtPdf's configure reads qtbase's static_runtime feature, which an installed qtbase does not
    # export; defining it here, as qtbase was built, lets QtPdf build against an installed Qt.
    set -- "$@" -DQT_FEATURE_static_runtime=OFF
  fi
  local bld="$W/build/$name"
  rm -rf "$bld"
  mkdir -p "$bld"
  # shellcheck disable=SC2046
  cmake -S "$SRC" -B "$bld" $(cmake_common) ${LIBCXX_ARGS[@]+"${LIBCXX_ARGS[@]}"} \
    -DFEATURE_qtwebengine_build=OFF -DFEATURE_qtpdf_build=ON \
    -DFEATURE_qtpdf_widgets_build=OFF -DFEATURE_qtpdf_quick_build=ON "$@"
  cp "$bld/config.summary" "$LOGS/$name.config.summary" 2>/dev/null || true
  grep -E 'Nodejs|Python3_EXECUTABLE|html5lib|GPerf|BISON_EXECUTABLE|FLEX_EXECUTABLE|QWELibClang|CMAKE_CXX_COMPILER:' "$bld/CMakeCache.txt" >"$LOGS/$name.cache-tools.txt" || true
  grep -q '^QT_FEATURE_qtpdf_build:INTERNAL=ON' "$bld/CMakeCache.txt" || {
    echo "configure turned QtPdf off; see $name.config.summary" >&2
    return 3
  }
  grep -E "QT_FEATURE_(qtpdf|webengine)[a-z_]*:INTERNAL" "$bld/CMakeCache.txt" >"$LOGS/$name.features.txt" || true
  cmake --build "$bld" --parallel "$JOBS"
  du -sh "$bld" >>"$LOGS/sizes.txt"
  cmake --install "$bld"
  ls -la "$PREFIX/lib" | grep -i pdf >>"$LOGS/$name.installed.txt" || true
  # The installed static QtPdf names response files in the build directory, which is deleted
  # next; they are kept beside the CMake package and the installed files are pointed at them.
  local bld_n
  bld_n="$(native_path "$bld")"
  {
    echo "== installed files naming the build directory"
    grep -rIn -F "$bld_n" "$PREFIX" | cut -c1-400 || true
    for f in $(find "$bld/src/pdf" -name 'QtPdf_*.rsp'); do echo "==== $f"; head -c 3000 "$f"; echo; done
  } >"$LOGS/$name.rsp.txt" 2>&1
  mkdir -p "$PREFIX/lib/cmake/Qt6Pdf/rsp"
  find "$bld/src/pdf" -name 'QtPdf_*.rsp' -exec cp {} "$PREFIX/lib/cmake/Qt6Pdf/rsp/" \;
  grep -rIl -F "$bld_n" "$PREFIX" | while read -r f; do
    sed -i.bak -E "s#$bld_n/src/pdf/[A-Za-z]+/[A-Za-z0-9_]+/#\${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/#g" "$f" && rm -f "$f.bak"
    echo "rewrote $f" >>"$LOGS/$name.rsp.txt"
  done || true
  { echo "== after the rewrite"; grep -rIn 'Qt6Pdf/rsp\|\.rsp' "$PREFIX/lib/cmake" | cut -c1-400; } >>"$LOGS/$name.rsp.txt" 2>&1 || true
  rm -rf "$bld"
}

pdfcheck() {
  local bld="$W/build/pdfcheck"
  rm -rf "$bld"
  # shellcheck disable=SC2046
  cmake -S "$HERE/pdfcheck" -B "$bld" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    "-DCMAKE_PREFIX_PATH=$(native_path "$PREFIX")" ${LIBCXX_ARGS[@]+"${LIBCXX_ARGS[@]}"} "$@"
  cmake --build "$bld" --verbose
  QT_QPA_PLATFORM=offscreen "$bld/pdfcheck"
}


# A step runs in a fresh shell, so that errexit holds inside it; under measure's || it would not.
if [ "${1:-}" = __step ]; then
  shift
  "$@"
  exit
fi
step() {
  local name="$1"; shift
  measure "$name" bash "$0" __step "$@"
}

step qtpdf-unpack unpack
rc=0
step qtpdf build_pdf qtpdf || rc=$?
if [ "$rc" -ne 0 ] && [ "$OS" = macos ]; then
  # QtPdf's configure accepts only AppleClang on Apple systems; this attempt shows how far
  # Apple's own compiler gets against the same Qt.
  echo "QtPdf with LLVM's clang failed ($rc); trying Apple's clang"
  CC=/usr/bin/clang CXX=/usr/bin/clang++ step qtpdf-appleclang build_pdf qtpdf-appleclang \
    -DCMAKE_C_COMPILER=/usr/bin/clang -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
    -DCMAKE_OBJC_COMPILER=/usr/bin/clang -DCMAKE_OBJCXX_COMPILER=/usr/bin/clang++ && rc=0
fi
if [ "$rc" -eq 0 ]; then
  step pdfcheck pdfcheck
fi
du -sh "$PREFIX" >>"$LOGS/sizes.txt"
disk_report end
exit "$rc"
