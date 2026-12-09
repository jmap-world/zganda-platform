#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds a static qtbase, qtshadertools and qtdeclarative into $PREFIX: the Qt that QtPdf and
# Qt Multimedia are then built against.

source "$(dirname "$0")/common.sh"
setup_toolchain
disk_report start

sum_of() {
  case "$1" in
    qtbase) echo cd837bb9fd631e20439a04eaa0c2f252f19ad92fdf5adf10229d0fbc2fab2d53 ;;
    qtdeclarative) echo 91853e52d7ba958bfd85ea46b5efcf4a3b28b02e7bcd0e7c97a7b797ed6d1ecc ;;
    qtshadertools) echo f8c5b9c91eca0927198918c537d1b4d515f96dc9a3b178a88a1ff1d2f85c7877 ;;
  esac
}

QTBASE_OPTS=(
  -DFEATURE_xcb=OFF -DFEATURE_xlib=OFF -DFEATURE_openssl=OFF -DINPUT_openssl=no
  -DFEATURE_sql=OFF -DFEATURE_testlib=ON -DFEATURE_icu=OFF
  -DFEATURE_system_zlib=OFF -DFEATURE_system_png=OFF -DFEATURE_system_jpeg=OFF
  -DFEATURE_system_freetype=OFF -DFEATURE_system_harfbuzz=OFF -DFEATURE_system_pcre2=OFF
  -DFEATURE_system_doubleconversion=OFF
)
case "$OS" in
  linux) QTBASE_OPTS+=(-DFEATURE_wayland=OFF -DFEATURE_fontconfig=OFF) ;;
esac

build_module() {
  local m="$1"; shift
  local src="$W/src/$m" bld="$W/build/$m"
  rm -rf "$src" "$bld"
  mkdir -p "$W/src" "$bld"
  local f
  f="$(fetch "$QT_BASE_URL/$m-everywhere-src-$QT_VERSION.tar.xz" "$(sum_of "$m")")"
  tar -xJf "$f" -C "$W/src"
  mv "$W/src/$m-everywhere-src-$QT_VERSION" "$src"
  # shellcheck disable=SC2046
  cmake -S "$src" -B "$bld" $(cmake_common) ${LIBCXX_ARGS[@]+"${LIBCXX_ARGS[@]}"} "$@"
  cp "$bld/config.summary" "$LOGS/$m.config.summary" 2>/dev/null || true
  cmake --build "$bld" --parallel "$JOBS"
  cmake --install "$bld"
  du -sh "$src" "$bld" "$PREFIX" >>"$LOGS/sizes.txt" 2>&1 || true
  rm -rf "$src" "$bld" "$f"
}

measure qtbase build_module qtbase "${QTBASE_OPTS[@]}"
measure qtshadertools build_module qtshadertools
measure qtdeclarative build_module qtdeclarative
du -sh "$PREFIX" >>"$LOGS/sizes.txt"
disk_report end
