#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds a minimal static Qt into $PREFIX: qtbase, qtshadertools, qtsvg, qtdeclarative and, on
# Linux, qtwayland. Each module's build directory is removed once it is installed.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

common=(
  -G Ninja
  -DCMAKE_BUILD_TYPE=Release
  "-DCMAKE_INSTALL_PREFIX=$(native "$PREFIX")"
  "-DCMAKE_PREFIX_PATH=$(native "$PREFIX")"
  -DBUILD_SHARED_LIBS=OFF
  -DQT_BUILD_EXAMPLES=OFF
  -DQT_BUILD_TESTS=OFF
  -DQT_BUILD_BENCHMARKS=OFF
  -DQT_GENERATE_SBOM=OFF
)
# Extra options for every module, e.g. -DQT_NO_APPLE_SDK_AND_XCODE_CHECK=ON on a Mac with the
# Command Line Tools but no Xcode.
read -r -a extra_all <<<"${QT_EXTRA_ALL:-}"
common+=(${extra_all[@]+"${extra_all[@]}"})

base=(
  -DFEATURE_sql=OFF
  -DFEATURE_xcb=OFF
  -DFEATURE_xlib=OFF
  -DFEATURE_icu=OFF
  -DFEATURE_system_pcre2=OFF
  -DFEATURE_system_harfbuzz=OFF
  -DFEATURE_system_png=OFF
  -DFEATURE_system_jpeg=OFF
)
case "$HOST_OS" in
  macos) base+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 -DFEATURE_openssl=OFF) ;;
  # KIO needs Qt's TLS classes, which on Linux only the OpenSSL backend provides. Qt loads
  # libssl at run time.
  linux) base+=(-DFEATURE_openssl=ON -DFEATURE_openssl_runtime=ON
           -DFEATURE_system_zlib=OFF -DFEATURE_fontconfig=ON -DFEATURE_dbus=ON
           -DFEATURE_dbus_linked=OFF -DFEATURE_xkbcommon=ON) ;;
  windows)
    base+=(-DFEATURE_system_zlib=OFF -DFEATURE_openssl=OFF)
    # Qt's "hybrid" C runtime: the C++ library and compiler runtime static (/MT), the
    # Universal CRT dynamic.
    if [ "${QT_HYBRID_CRT:-1}" = 1 ]; then base+=(-DFEATURE_static_compiler_runtime=ON); fi
    ;;
esac

declarative=(-DFEATURE_qml_network=OFF -DFEATURE_qml_debug=OFF)

build_module() {
  local name="$1"; shift
  local src
  src="$(fetch "$name")"
  local dir="$WORK/build/$name"
  cmake -S "$(native "$src")" -B "$(native "$dir")" "${common[@]}" "$@"
  cmake --build "$(native "$dir")"
  cmake --install "$(native "$dir")"
  rm -rf "$dir"
}

ONLY="${ONLY:-qtbase qtshadertools qtsvg qtdeclarative qtwayland}"
want() { grep -qw -- "$1" <<<"$ONLY"; }
want qtbase && step qtbase build_module qtbase "${base[@]}"
want qtshadertools && step qtshadertools build_module qtshadertools
want qtsvg && step qtsvg build_module qtsvg
want qtdeclarative && step qtdeclarative build_module qtdeclarative "${declarative[@]}"
if [ "$HOST_OS" = linux ] && want qtwayland; then
  step qtwayland build_module qtwayland -DFEATURE_wayland_server=OFF
fi
rm -rf "$WORK/src"/qt*-everywhere-src-*
