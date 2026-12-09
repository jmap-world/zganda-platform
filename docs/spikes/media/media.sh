#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds FFmpeg statically and decode-only into $PREFIX, then Qt Multimedia against it with
# QT_DEPLOY_FFMPEG off; records where the installed Qt files name FFmpeg's paths; then moves the
# whole prefix, rewrites those paths, and links a check program from the moved prefix.

source "$(dirname "$0")/common.sh"
HERE="$(cd "$(dirname "$0")" && pwd)"
setup_toolchain
disk_report start

FF_SRC="$W/src/ffmpeg"
FF_BLD="$W/build/ffmpeg"

ffmpeg_build() {
  local f
  f="$(fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" "$FFMPEG_SHA256")"
  rm -rf "$FF_SRC" "$FF_BLD"
  mkdir -p "$W/src" "$FF_BLD"
  tar -xJf "$f" -C "$W/src"
  mv "$W/src/ffmpeg-$FFMPEG_VERSION" "$FF_SRC"
  local opts=(
    "--prefix=$PREFIX"
    --enable-static --disable-shared --enable-pic
    --disable-programs --disable-doc --disable-debug
    --disable-avdevice --disable-avfilter
    --disable-encoders --disable-muxers --disable-network
    --disable-autodetect --disable-gpl --disable-nonfree --disable-version3
  )
  case "$OS" in
    linux)
      opts+=("--cc=$CC" "--cxx=$CXX" "--ar=$LLVM/bin/llvm-ar" "--ranlib=$LLVM/bin/llvm-ranlib"
        "--nm=$LLVM/bin/llvm-nm" --extra-ldflags=-fuse-ld=lld --enable-vaapi --enable-libdrm)
      [ "$ARCH" = x64 ] && opts+=(--x86asmexe=nasm)
      ;;
    windows)
      opts+=(--toolchain=msvc --target-os=win64 --enable-d3d11va --enable-dxva2)
      [ "$ARCH" = arm64 ] && opts+=(--arch=aarch64)
      ;;
  esac
  echo "ffmpeg configure: ${opts[*]}" >"$LOGS/ffmpeg-options.txt"
  (cd "$FF_BLD" && "$FF_SRC/configure" "${opts[@]}") || { cat "$FF_BLD/ffbuild/config.log" | tail -80; return 1; }
  grep -E '^(ARCH|HAVE_NEON|HAVE_AS_FUNC|AS|CC)[ =]' "$FF_BLD/ffbuild/config.mak" >>"$LOGS/ffmpeg-options.txt" || true
  make -C "$FF_BLD" -j"$JOBS"
  make -C "$FF_BLD" install
  du -sh "$FF_SRC" "$FF_BLD" >>"$LOGS/sizes.txt"
  ls -la "$PREFIX/lib" >"$LOGS/ffmpeg-installed.txt"
  cat "$PREFIX"/lib/pkgconfig/libav*.pc "$PREFIX"/lib/pkgconfig/libsw*.pc >"$LOGS/ffmpeg-pc.txt" 2>&1 || true
  rm -rf "$FF_SRC" "$FF_BLD" "$f"
}

multimedia_build() {
  local m=qtmultimedia src="$W/src/qtmultimedia" bld="$W/build/qtmultimedia"
  rm -rf "$src" "$bld"
  local f
  f="$(fetch "$QT_BASE_URL/$m-everywhere-src-$QT_VERSION.tar.xz" 5a125bc2bede8c6512296e0f3204a9922741fd144fcae7d4a66b3c007bb125e3)"
  tar -xJf "$f" -C "$W/src"
  mv "$W/src/$m-everywhere-src-$QT_VERSION" "$src"
  local extra=()
  [ "$OS" = linux ] && extra+=(-DFEATURE_gstreamer=OFF -DFEATURE_pipewire=OFF)
  # shellcheck disable=SC2046
  cmake -S "$src" -B "$bld" $(cmake_common) ${LIBCXX_ARGS[@]+"${LIBCXX_ARGS[@]}"} \
    -DFEATURE_ffmpeg=ON "-DFFMPEG_DIR=$(native_path "$PREFIX")" -DQT_DEPLOY_FFMPEG=OFF \
    -DFEATURE_spatialaudio=OFF -DFEATURE_quick3d=OFF ${extra[@]+"${extra[@]}"}
  cp "$bld/config.summary" "$LOGS/qtmultimedia.config.summary" 2>/dev/null || true
  grep -i 'ffmpeg' "$bld/CMakeCache.txt" >"$LOGS/qtmultimedia.cache-ffmpeg.txt" || true
  cmake --build "$bld" --parallel "$JOBS"
  cmake --install "$bld"
  du -sh "$src" "$bld" >>"$LOGS/sizes.txt"
  rm -rf "$src" "$bld" "$f"
}

# Every installed file that names the prefix, and the lines that name it.
inspect() {
  local p
  p="$(native_path "$PREFIX")"
  {
    echo "prefix as written: $p"
    echo "== files under the prefix naming it"
    grep -rIl -F "$p" "$PREFIX" | sed "s|^$PREFIX/||" | sort || true
    if [ "$OS" = windows ]; then
      echo "== files naming it with backslashes"
      grep -rIl -F "$(cygpath -w "$PREFIX")" "$PREFIX" | sed "s|^$PREFIX/||" | sort || true
    fi
  } >"$LOGS/prefix-references.txt" 2>&1
  {
    for prl in $(find "$PREFIX" -name '*FFmpegMediaPluginImpl*.prl' -o -name '*ffmpegmediaplugin*.prl'); do
      echo "==== $prl"; cat "$prl"
    done
    echo "==== CMake files naming FFmpeg"
    grep -rIn -i 'ffmpeg\|libav\|avcodec' "$PREFIX/lib/cmake" | grep -v -i '^[^:]*FindFFmpeg.cmake' | cut -c1-600 || true
    echo "==== Qt6FFmpegMediaPluginImplPrivateDependencies.cmake"
    cat "$PREFIX/lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake"
    echo "==== qt_lib_multimedia_private.pri lines naming the prefix"
    grep -n -F "$(native_path "$PREFIX")" "$PREFIX/mkspecs/modules/qt_lib_multimedia_private.pri" | cut -c1-800 || true
    echo "==== FindFFmpeg as installed"
    find "$PREFIX/lib/cmake" -name 'FindFFmpeg.cmake' -exec ls -la {} \;
  } >"$LOGS/ffmpeg-references.txt" 2>&1
  find "$PREFIX" -iname '*ffmpeg*' | sed "s|^$PREFIX/||" | sort >"$LOGS/ffmpeg-files.txt"
}

# Configures, builds and runs the check program against the prefix given.
mmcheck() {
  local prefix="$1" name="$2"
  local bld="$W/build/$name"
  rm -rf "$bld"
  cmake -S "$HERE/mmcheck" -B "$bld" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    "-DCMAKE_PREFIX_PATH=$(native_path "$prefix")" ${LIBCXX_ARGS[@]+"${LIBCXX_ARGS[@]}"}
  cmake --build "$bld" --verbose >"$LOGS/$name.build.txt" 2>&1 || { tail -60 "$LOGS/$name.build.txt"; return 1; }
  echo "FFmpeg archives on the link line:"
  grep -o '[^ ]*\(avcodec\|avformat\|avutil\|swscale\|swresample\)\.\(a\|lib\)' "$LOGS/$name.build.txt" | sort -u || true
  grep -o '[^ ]*FFMPEG_DIR[^ ]*' "$bld/CMakeCache.txt" || true
  if [ "$OS" = linux ]; then
    echo "shared libraries the check program needs:"
    "$LLVM/bin/llvm-readelf" -d "$bld/mmcheck" | grep NEEDED || true
  fi
  ls -la "$bld/mmcheck"* | head -3
  QT_QPA_PLATFORM=offscreen QT_MEDIA_BACKEND=ffmpeg "$bld/mmcheck"
}

# Rewrites every installed file that names the absolute prefix so that it names the prefix
# relative to itself: the FFmpeg directory Qt recorded for its CMake package, FFmpeg's pkg-config
# files, the qmake module file, and Qt's record of its own build prefix.
rewrite() {
  local root="$1" old="$2" f
  f="$root/lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake"
  sed -i.bak "s|\"$old\"|\"\${CMAKE_CURRENT_LIST_DIR}/../../..\"|" "$f" && rm -f "$f.bak"
  local old_u
  old_u="$PREFIX"
  for f in "$root"/lib/pkgconfig/libav*.pc "$root"/lib/pkgconfig/libsw*.pc; do
    sed -i.bak -e "s|$old|\${pcfiledir}/../..|g" -e "s|$old_u|\${pcfiledir}/../..|g" "$f" && rm -f "$f.bak"
  done
  f="$root/mkspecs/modules/qt_lib_multimedia_private.pri"
  sed -i.bak "s|$old/|\$\$[QT_INSTALL_PREFIX]/|g" "$f" && rm -f "$f.bak"
  f="$root/lib/cmake/Qt6BuildInternals/QtBuildInternalsExtra.cmake"
  { grep -n -F "$old" "$f" | cut -c1-300 >>"$LOGS/rewrite.txt"; } || true
  {
    echo "== files still naming the old prefix after the rewrite"
    grep -rIl -F "$old" "$root" || true
    echo "== the rewritten lines"
    grep -n 'initially_configured_ffmpeg_dir "' "$root/lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake"
    grep -n '^prefix=' "$root/lib/pkgconfig/libavcodec.pc"
    grep -n 'FFMPEG' "$root/mkspecs/modules/qt_lib_multimedia_private.pri" | cut -c1-300
  } >>"$LOGS/rewrite.txt" 2>&1
}

relocate() {
  local old new f
  old="$(native_path "$PREFIX")"
  mv "$PREFIX" "$W/moved"
  new="$W/moved"
  local rc=0
  echo "== 1. moved prefix, no rewrite, nothing at the old path"
  mmcheck "$new" mmcheck-moved || rc=$?
  echo "result 1: exit $rc"
  echo "== 2. moved prefix, no rewrite, an empty directory at the old path"
  mkdir -p "$PREFIX"
  rc=0
  mmcheck "$new" mmcheck-decoy || rc=$?
  echo "result 2: exit $rc"
  echo "== 2b. moved prefix, no rewrite, a copy of FFmpeg's libraries and headers at the old path"
  mkdir -p "$PREFIX/lib" "$PREFIX/include"
  for f in "$new"/lib/libav* "$new"/lib/libsw* "$new"/lib/av*.lib "$new"/lib/sw*.lib; do
    if [ -f "$f" ]; then cp "$f" "$PREFIX/lib/"; fi
  done
  cp -r "$new"/include/libav* "$new"/include/libsw* "$PREFIX/include/"
  rc=0
  mmcheck "$new" mmcheck-stale || rc=$?
  echo "result 2b: exit $rc"
  rewrite "$new" "$old"
  cat "$LOGS/rewrite.txt"
  echo "== 3. moved prefix, rewritten, the copy of FFmpeg still at the old path"
  rc=0
  mmcheck "$new" mmcheck-rewritten || rc=$?
  echo "result 3: exit $rc"
  rm -rf "$PREFIX"
  mv "$W/moved" "$PREFIX"
  return "$rc"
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

rc=0
step ffmpeg ffmpeg_build || exit 1
step qtmultimedia multimedia_build || exit 1
inspect
cat "$LOGS/ffmpeg-references.txt" | head -200
step mmcheck mmcheck "$PREFIX" mmcheck || rc=$?
step relocate relocate || rc=$?
du -sh "$PREFIX" >>"$LOGS/sizes.txt"
disk_report end
exit "$rc"
