#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds, as static libraries and static plugins into the static Qt's own prefix, the KDE
# libraries a Kirigami window with Kirigami Addons, the desktop style and Breeze needs, and on
# Linux plasma-integration's platform theme with what it needs (KIO and the rest).
# Inputs beyond lib.sh's: LIBINTL_LIBRARIES and LIBINTL_INCLUDE (macOS and Windows), and
# ZLIB_ROOT (Windows).

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

common=(
  -G Ninja
  -DCMAKE_BUILD_TYPE=Release
  "-DCMAKE_INSTALL_PREFIX=$(native "$PREFIX")"
  "-DCMAKE_PREFIX_PATH=$(native "$PREFIX")"
  -DBUILD_SHARED_LIBS=OFF
  -DBUILD_TESTING=OFF
  -DBUILD_QCH=OFF
  -DBUILD_DOCS=OFF
  -DBUILD_EXAMPLES=OFF
  -DBUILD_DESIGNERPLUGIN=OFF
  -DBUILD_PYTHON_BINDINGS=OFF
  -DKF_SKIP_PO_PROCESSING=ON
  -DCMAKE_INSTALL_LIBDIR=lib
  # QML modules and Qt plugins go where the static Qt keeps its own, so that one import path
  # and one plugin path cover both.
  -DKDE_INSTALL_USE_QT_SYS_PATHS=ON
  -DCMAKE_DISABLE_FIND_PACKAGE_KF6DocTools=ON
  -DCMAKE_DISABLE_FIND_PACKAGE_Qt6Designer=ON
)
case "$HOST_OS" in
  macos) common+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0) ;;
  linux)
    common+=(-DWITH_X11=OFF -DWITHOUT_X11=ON -DWITH_WAYLAND=ON -DKWINDOWSYSTEM_X11=OFF
      -DKWINDOWSYSTEM_WAYLAND=ON)
    # The KIO chain's packages do not find all their static libraries' dependencies; this
    # finds every installed package first. config-deps.py lists what it covers.
    common+=("-DCMAKE_PROJECT_INCLUDE=$SPIKE/cmake/find-installed.cmake")
    ;;
  windows)
    # Qt was built with the hybrid C runtime: /MT objects. Every library linked with it must
    # be /MT as well, or the link fails on mismatched RuntimeLibrary records.
    common+=(-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded)
    # ECM packs application templates with GNU tar when it finds one; Git's tar reads D:/ in an
    # archive name as a remote host. Windows' own tar is not GNU tar, so ECM falls back to
    # cmake -E tar.
    common+=(-D_tar_executable=C:/Windows/System32/tar.exe)
    # vcpkg names its static zlib libzs.lib, which FindZLIB does not look for; name the file.
    if [ -n "${ZLIB_ROOT:-}" ]; then
      zlib_lib=""
      for n in libzs zs zlibstatic zlib; do
        if [ -z "$zlib_lib" ] && [ -f "$ZLIB_ROOT/lib/$n.lib" ]; then zlib_lib="$ZLIB_ROOT/lib/$n.lib"; fi
      done
      common+=("-DZLIB_ROOT=$(native "$ZLIB_ROOT")" "-DZLIB_INCLUDE_DIR=$(native "$ZLIB_ROOT/include")"
        "-DZLIB_LIBRARY=$(native "$zlib_lib")")
    fi
    ;;
esac

intl=()
if [ -n "${LIBINTL_LIBRARIES:-}" ]; then
  intl=("-DLibIntl_LIBRARIES=$LIBINTL_LIBRARIES" "-DLibIntl_INCLUDE_DIRS=$LIBINTL_INCLUDE")
fi

kde() {
  local name="$1"; shift
  local src dir="$WORK/build/$name"
  src="$(fetch "$name")"
  cmake -S "$(native "$src")" -B "$(native "$dir")" "${common[@]}" "$@"
  cmake --build "$(native "$dir")"
  cmake --install "$(native "$dir")"
  rm -rf "$dir"
}

# wayland-protocols is built with Meson, and installs only protocol files and a pkg-config file.
# Its source is named here rather than in sources.txt, which keys the static Qt's cache.
wayland_protocols() {
  local url=https://gitlab.freedesktop.org/-/project/2891/uploads/b09ec29f7a671bffbfa8896065864a04/wayland-protocols-1.50.tar.xz
  local sha=4460c20cfcf68b994a5ee206ed15fc19ad312f16c96075186e83b0e3f4aa48a5
  local file="$DOWNLOADS/wayland-protocols-1.50.tar.xz" src="$WORK/src/wayland-protocols-1.50"
  local dir="$WORK/build/wayland-protocols"
  curl -fsSL --retry 5 -o "$file" "$url"
  [ "$(sha256sum "$file" | awk '{print $1}')" = "$sha" ]
  mkdir -p "$WORK/src"
  tar -xJf "$file" -C "$WORK/src"
  meson setup "$dir" "$src" --prefix "$PREFIX" -Dtests=false
  meson install -C "$dir"
  rm -rf "$dir"
}
export PKG_CONFIG_PATH="$PREFIX/share/pkgconfig:$PREFIX/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

ONLY="${ONLY:-}"
build() {
  local name="$1"
  if [ -n "$ONLY" ] && ! grep -qw -- "$name" <<<"$ONLY"; then return 0; fi
  step "$@"
}

linux() { [ "$HOST_OS" = linux ]; }

build extra-cmake-modules kde extra-cmake-modules
# KWindowSystem needs wayland-protocols 1.46 or later; Ubuntu 24.04 has 1.34.
linux && build wayland-protocols wayland_protocols
linux && build plasma-wayland-protocols kde plasma-wayland-protocols
build kconfig kde kconfig
build kcoreaddons kde kcoreaddons
build kguiaddons kde kguiaddons
build ki18n kde ki18n ${intl[@]+"${intl[@]}"}
build kcolorscheme kde kcolorscheme
build karchive kde karchive -DCMAKE_DISABLE_FIND_PACKAGE_BZip2=ON \
  -DCMAKE_DISABLE_FIND_PACKAGE_LibLZMA=ON \
  -DWITH_BZIP2=OFF -DWITH_LIBLZMA=OFF -DWITH_LIBZSTD=OFF -DWITH_OPENSSL=OFF
build kwidgetsaddons kde kwidgetsaddons
if [ "$HOST_OS" = windows ]; then
  # Breeze's icon resource generator turns each symbolic link into an alias and refuses two
  # identical files, so the links must stay links. Git's tar copies a link by default; told to
  # make native NTFS links (the runner's account may create them), it still cannot make one
  # before its target exists. The archive is extracted afresh twice: the second pass makes the
  # links whose targets came later.
  icons_dir="$(fetch breeze-icons)"
  rm -rf "$icons_dir"
  for pass in 1 2; do
    MSYS=winsymlinks:nativestrict tar -xJf "$DOWNLOADS/$(basename "$icons_dir").tar.xz" \
      -C "$WORK/src" 2>"$WORK/breeze-icons-tar-$pass.log" || true
    echo "pass $pass: $(grep -c 'Cannot create symlink' "$WORK/breeze-icons-tar-$pass.log") links not made," \
      "$(grep -v 'File exists' "$WORK/breeze-icons-tar-$pass.log" | grep -c 'Cannot create symlink') for want of a target"
  done
  find "$icons_dir/icons" -type l | wc -l | sed 's/^/symbolic links: /'
  for p in "$SPIKE"/patches/breeze-icons-*.patch; do
    [ -e "$p" ] || continue
    patch -d "$icons_dir" -p1 --forward <"$p"
  done
fi
build breeze-icons kde breeze-icons -DWITH_ICON_GENERATION=OFF -DICONS_LIBRARY=ON
build kiconthemes kde kiconthemes
build kcrash kde kcrash
# The desktop style's text fields import org.kde.sonnet. Its spell-checking backends are left
# out: each is a plugin of its own, outside this spike.
build sonnet kde sonnet -DSONNET_NO_BACKENDS=ON -DCMAKE_DISABLE_FIND_PACKAGE_HUNSPELL=ON \
  -DCMAKE_DISABLE_FIND_PACKAGE_ASPELL=ON -DCMAKE_DISABLE_FIND_PACKAGE_HSPELL=ON \
  -DCMAKE_DISABLE_FIND_PACKAGE_VOIKKO=ON
build kwindowsystem kde kwindowsystem
linux && build kdbusaddons kde kdbusaddons
linux && build kglobalaccel kde kglobalaccel
build kirigami kde kirigami -DCMAKE_DISABLE_FIND_PACKAGE_OpenMP=ON
build qqc2-desktop-style kde qqc2-desktop-style
build kirigami-addons kde kirigami-addons
build breeze kde breeze -DBUILD_QT5=OFF -DBUILD_CURSOR=OFF -DWITH_DECORATIONS=OFF \
  -DWITH_WALLPAPERS=OFF -DCMAKE_DISABLE_FIND_PACKAGE_KF6FrameworkIntegration=ON \
  -DCMAKE_DISABLE_FIND_PACKAGE_KF6KCMUtils=ON

if linux; then
  build kcodecs kde kcodecs
  build kitemviews kde kitemviews
  build kconfigwidgets kde kconfigwidgets
  build kcompletion kde kcompletion
  build kservice kde kservice
  build solid kde solid -DUDEV_DISABLED=ON
  build knotifications kde knotifications
  build kjobwidgets kde kjobwidgets
  build kbookmarks kde kbookmarks
  build kio kde kio -DCMAKE_DISABLE_FIND_PACKAGE_KF6KDED=ON
  build kstatusnotifieritem kde kstatusnotifieritem
  build plasma-integration kde plasma-integration -DBUILD_QT5=OFF -DBUILD_QT6=ON \
    -DCMAKE_DISABLE_FIND_PACKAGE_XDGDesktopPortalKDE=ON
fi
rm -rf "$WORK/src"

# For each KDE package, the dependencies of its static libraries that its CMake package does not
# find; a consumer must find them itself.
mkdir -p "$WORK/out"
{ python3 "$SPIKE/config-deps.py" "$PREFIX" || python "$SPIKE/config-deps.py" "$PREFIX"; } | tee "$WORK/out/config-deps.txt" || true
