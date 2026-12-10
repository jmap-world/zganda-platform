# What the spikes found

A research record, written on 2026-12-09 from three spike branches run on GitHub's hosted runners
the same day. It answers items 1, 2, 3, 4, 6 and 8 of the design's §9, and two questions the plan
added: how the toolchain is selected on each runner, and which C runtime flags Windows uses
(`WINDOWS_CRT`). Item 5 (input methods on live desktops) is checked in zganda's adoption stage.
Item 7 (what breaks the first bit-for-bit comparison) is answered by the first weekly cold run.

This file is a dated record: what is written here is not rewritten when the design moves on.
Later measurements, such as the Qt layer's times and the first cold run's differences, are added
as dated sections at the end. The design
([`superpowers/specs/2026-12-09-zganda-platform-design.md`](superpowers/specs/2026-12-09-zganda-platform-design.md))
and the plan ([`superpowers/plans/2026-12-09-zganda-platform.md`](superpowers/plans/2026-12-09-zganda-platform.md))
state what follows from it.

## Where the evidence is

The spike branches were deleted after their final trees were archived in
[`spikes/`](spikes/README.md), one folder each, beside this record. Their workflows sit in each
folder's `workflows/`, where GitHub does not run them. Commit names below are those of the deleted
branches; the archive holds each branch's final state.
The repository uses SHA-256 object names; short names below are their first seven characters.

| Branch        | Last commit                                                        | Workflow                                 | Scripts                                                                                                                                                                    | Answers                                          |
| ------------- | ------------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `spike/llvm`  | `8c645cd656bfb99a5e617459169babfcb2a3a030ef9fea5b8002899b6e71e21a` | `spikes/llvm/workflows/spike-llvm.yml`   | `spikes/llvm/llvm-archive.sh`, `spikes/llvm/fuzz-asan.sh`, `spikes/llvm/fuzz-asan/`, `spikes/llvm/probe-unix.sh`, `spikes/llvm/probe-windows.ps1`                          | items 4 and 8, toolchain selection, runner disks |
| `spike/kde`   | `caaee8007e61b8ffee628d87b8a328f7a385cb24821710f4d2f9f711fe8340f4` | `spikes/kde/workflows/spike-kde.yml`     | `spikes/kde/` (`qt.sh`, `kde.sh`, `hello.sh`, `crt.sh`, `tools.sh`, `lib.sh`, `sources.txt`, `patches/`, `hello/`, `crt/`, `cmake/find-installed.cmake`, `config-deps.py`) | item 1, `WINDOWS_CRT`                            |
| `spike/media` | `9f1af66dff0b090f37530bfb894dd6175b98c30272dad834a9e065f995f8c7ea` | `spikes/media/workflows/spike-media.yml` | `spikes/media/` (`common.sh`, `qt-base.sh`, `qtpdf.sh`, `media.sh`, `pdfcheck/`, `mmcheck/`)                                                                               | items 2 and 3                                    |

A run's address is `https://github.com/jmap-world/zganda-platform/actions/runs/<run>`.

The runners, as they reported themselves:

| Label              | Image                                                                                                | CPU, memory                                           | Free disk at start                         |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| `macos-26`         | macOS 26.7.2 (25G332)                                                                                | 3 cores Apple M1 (virtual), 7 GiB                     | 95–96 GiB on the data volume               |
| `ubuntu-26.04`     | Linux jobs in `ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391` | 4 cores (AWS Xeon 6975P-C or Azure EPYC 9V74), 15 GiB | 86–91 GB on `/`                            |
| `ubuntu-26.04-arm` | same container                                                                                       | 4 cores Neoverse-V3, 15 GiB                           | 104–106 GB on `/`                          |
| `windows-2025`     | `win25-vs2026` 20261129.326.1 (Windows Server 2025, build 26100)                                     | 4 cores                                               | `C:` 27–30 GB of 150, `D:` 147 GB of 150   |
| `windows-11-arm`   | `win11-vs2026-arm64` 20261127.230.1 (Windows 11, build 26200)                                        | 4 cores                                               | `C:` 124–125 GB of 256, `D:` 220 GB of 220 |

Versions used: Qt 6.12.1; KDE Frameworks 6.32.0, Kirigami Addons 1.16.2, Breeze 6.8.4,
plasma-integration 6.8.4 (zganda's `kde/pins.toml`); LLVM 23.1.5; CMake 4.5.1; Ninja 1.13.2;
Rust 1.100.1; cxx-qt and cxx-qt-lib at zganda's locked revision `2e0365c`, cxx 1.0.205; the fuzz
nightly `nightly-2026-12-05`. On Windows both images carry Visual Studio 2026 18.12.1 with the
default MSVC toolset 14.52.37025 and the Windows SDK 10.0.26100.0.

## Decisions

Taken on these findings, all on 2026-12-09:

- **Windows uses the MSVC toolset and Windows SDK that the runner image provides, unpinned.**
  The developer's decision. The image's default toolset (14.52 today) cannot be installed by a
  versioned component, so it cannot be pinned (see "Toolchain selection"). Each Windows job
  records the toolset and SDK it found; they are part of the layer identity, so an image update
  rebuilds the Windows layers, and they are written to the layer record and the SBOM.
- **Linux Qt is built with OpenSSL loaded at run time** (`-DFEATURE_openssl=ON
  -DFEATURE_openssl_runtime=ON`), because KIO, which plasma-integration brings in, needs Qt's TLS
  classes. macOS and Windows Qt stay without OpenSSL. The developer's decision.
- **The platform carries the Kirigami patch `kirigami-02-no-qml-network.patch`**, and Qt keeps
  `qml-network` off. The developer's decision.
- **QtPdf on macOS is built with the pinned Xcode's AppleClang** and ships as ordinary object
  archives, without LTO bitcode, because AppleClang's bitcode is not LLVM 23's. It was the only
  working path found; everything else on macOS stays on LLVM 23. The controller's decision.
- **KWindowSystem's Wayland back end and `KIconEnginePlugin` are ported to static plugins** by
  patches in the KDE layer, and checked by the smoke test, because the design relies on Wayland
  window activation and on KDE's icon theming. If a port proves impossible, the developer is
  asked then. The controller's decision.
- **The spikes ran in parallel on three branches**, and their final trees are archived in
  `spikes/` as the evidence this file cites. The controller's decision.

None of the findings is of the kind that stops the plan: every library linked statically, the
fuzz nightly's ASan runtime accepts the platform's instrumented C++, QtPdf builds on Windows arm64,
and every layer fits well under the 330-minute job limit.

## Item 1: static KDE plugins linked into a cxx-qt program

**Question.** Can a minimal static Qt 6.12.1 (qtbase, qtshadertools, qtsvg, qtdeclarative, and
qtwayland on Linux) carry Kirigami, Kirigami Addons, qqc2-desktop-style and Breeze as static QML
plugins, and on Linux plasma-integration as a static platform theme, all linked into a cxx-qt
program that opens a Kirigami window offscreen? Which patches does it take, and how do
`Q_IMPORT_QML_PLUGIN` and `Q_IMPORT_PLUGIN` reach the program from cxx-qt's
`link_qt_object_files`?

**Runners.** `macos-26` (Xcode 26.6, LLVM 23.1.5), `ubuntu-26.04` (container, LLVM 23.1.5 with
libc++ linked statically), `windows-2025` (MSVC 14.52, Qt's hybrid C runtime option, building on
`D:`).

**Commands.** `spike/kde` at `caaee80`. The workflow runs `tools.sh`, then `qt.sh` (cached per
runner), then `kde.sh` (cached), then `hello.sh`.

- Every Qt module: `-DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_TYPE=Release`, no examples, tests or
  SBOM. qtbase without `sql`, `xcb`, `xlib` and `icu`; with `openssl` and `openssl_runtime` on
  Linux only; on Linux with `fontconfig`, `dbus` (`dbus_linked=OFF`) and `xkbcommon`; on Windows
  with `-DFEATURE_static_compiler_runtime=ON`. qtdeclarative with `-DFEATURE_qml_network=OFF
  -DFEATURE_qml_debug=OFF`. qtwayland with `-DFEATURE_wayland_server=OFF`. macOS deployment
  target 15.0.
- Every KDE package: `-DBUILD_SHARED_LIBS=OFF`, testing, QCH, docs, examples, the designer plugin
  and the Python bindings off, `-DKF_SKIP_PO_PROCESSING=ON`, `-DKDE_INSTALL_USE_QT_SYS_PATHS=ON`
  (so one QML import path and one plugin path cover Qt and KDE), and on Windows
  `-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`. On Linux every package also gets
  `-DWITH_X11=OFF -DWITHOUT_X11=ON -DWITH_WAYLAND=ON` and
  `-DCMAKE_PROJECT_INCLUDE=cmake/find-installed.cmake`.
- Build order: extra-cmake-modules, (Linux) wayland-protocols 1.50 and plasma-wayland-protocols,
  kconfig, kcoreaddons, kguiaddons, ki18n, kcolorscheme, karchive, kwidgetsaddons, breeze-icons
  (`WITH_ICONS_LIBRARY` on, its default; `WITH_ICON_GENERATION=OFF`), kiconthemes, kcrash, sonnet,
  kwindowsystem, (Linux) kdbusaddons and kglobalaccel, kirigami, qqc2-desktop-style,
  kirigami-addons, breeze; then on Linux kcodecs, kitemviews, kconfigwidgets, kcompletion,
  kservice, solid, knotifications, kjobwidgets, kbookmarks, kio, kstatusnotifieritem,
  plasma-integration.
- The program, `hello/`: a cxx-qt crate with a `#[qml_element]` and a `Main.qml` holding a
  `Kirigami.ApplicationWindow` with a FormCard page. It uses the Breeze QStyle, the
  `org.kde.desktop` Quick Controls style and the software scene graph; reports the platform
  theme, the style and an icon lookup; grabs the window to a PNG; and fails on any QML error or
  if `Kirigami.Theme` is not `PlasmaDesktopTheme`. `hello.sh` builds a C++-only control
  (`qt_add_executable`), the Rust program, and the Rust program again with
  `link_qt_object_files` on.

**Result.** Everything links and runs on all three runners: run 48287720958 (`826e631`, KDE
built afresh) and run 48293465803 (`caaee80`, every job passing).

| Runner       | C++ control | Rust program | Rust with `link_qt_object_files` | Platform theme                          | Link line (lines / `_init` objects / object sources) | Binary |
| ------------ | ----------- | ------------ | -------------------------------- | --------------------------------------- | ---------------------------------------------------- | ------ |
| macos-26     | runs        | runs         | runs                             | Qt's offscreen theme                    | 486 / 298 / 10                                       | 76 MB  |
| ubuntu-26.04 | runs        | runs         | runs                             | `KdePlatformTheme` (plasma-integration) | 511 / 290 / 19                                       | 101 MB |
| windows-2025 | runs        | runs         | runs                             | Qt's offscreen theme                    | 523 / 292 / 10                                       | 69 MB  |

Each program reports `qstyle=breeze`, `quick-style=org.kde.desktop`,
`kirigami-theme=PlasmaDesktopTheme` and `document-open=found`, and links 75 to 80 static plugins.
On Linux, `QT_QPA_PLATFORMTHEME=kde` gives plasma-integration's `KdePlatformTheme` with the
`breeze` icon theme. No QML failure; the warnings are the old plugin IID KDE's QML plugins still
declare, the missing hicolor theme, the colour scheme name, and on Linux the C locale. Under the
offscreen platform on Windows, text was drawn as boxes until `QT_QPA_FONTDIR` pointed at
`C:/Windows/Fonts`: the offscreen platform reads fonts from one directory only.

**How the static plugins reach the program.** cxx-qt's `link_qt_object_files` reaches none of
them. It reads `QMAKE_PRL_LIBS` from the `.prl` files of the Qt modules named in
`CxxQtBuilder::qt_module`, and passes the `.o`/`.obj` files listed there (the modules' own
resource objects) to `cc::Build::object`. It never reads a plugin's `.prl` or a KDE package's
CMake export, and emits no `Q_IMPORT_PLUGIN` or `Q_IMPORT_QML_PLUGIN`. It generates the static
initialiser for the program's own QML module only.

The working route is a CMake probe. `hello/build.rs` configures `hello/probe/`, a small CMake
project that finds Qt and the KDE packages, links one target, `linkset`, to them, and runs
`qt_import_plugins` and `qt_import_qml_plugins` through `qt_add_executable`'s finaliser, as a C++
program would. `build.rs` reads that target through CMake's file API (`codemodel-v2`) and emits,
in CMake's order, every link fragment and every object source as `cargo::rustc-link-arg`, and
gives the include directories, definitions and interface C++ sources to the `cc` build. The
plugins arrive by four routes:

1. **QML plugins.** qmlimportscanner reads the program's QML (and `probe/imports/imports.qml`
   for the style's own imports); the finaliser links each imported module's plugin with its
   `<plugin>_init` object, whose initialiser runs `Q_IMPORT_QML_PLUGIN`. These are link
   fragments.
2. **Qt's own non-QML plugins** (platform, image formats, icon engines, styles). Their
   `<Plugin>_init` objects are _sources_ of the target, not link fragments. Reading only the
   link fragments links the archive but never runs its initialiser: "Could not find the Qt
   platform plugin offscreen".
3. **KDE's non-QML plugins**: Breeze's QStyle (`StylePlugin`), the Kirigami platform plugin
   (`KirigamiPlasmaFactory`) and, on Linux, plasma-integration's theme
   (`KdePlatformThemePlugin`). The patches build them as static Qt plugins and export them
   (`Breeze::breeze6`, `KF6::org.kde.desktop`, `KDE::KDEPlasmaPlatformTheme6`). They have no
   `_init` object, so the program's C++ names each with `Q_IMPORT_PLUGIN(<class>)`.
4. **Interface sources.** KConfigGui gives consumers
   `include/KF6/KConfigGui/kconfigguistaticinitializer.cpp` as an `INTERFACE` source; `build.rs`
   compiles every non-generated C++ source of the target.

A static program must also call `KIconTheme::initTheme()` before creating the application, and
link `KF6::IconThemes` itself; otherwise nothing sets Breeze as the fallback icon theme and no
icon is found. With `link_qt_object_files` on as well, all three linkers accept the module
resource objects named twice; the feature adds nothing once the probe's link line is used.

**The Rust link on Linux.** rustc passes `-nodefaultlibs` to clang++, so no C++ library is added
and the first link failed on every `std::__1::` symbol. The working flags are
`RUSTFLAGS=-C link-arg=-fuse-ld=lld -C link-arg=-stdlib=libc++ -C link-arg=-l:libc++.a
-C link-arg=-l:libc++abi.a -C link-arg=-lpthread`, with `CXXSTDLIB=` empty so the `cc` crate adds
no `-lstdc++`.

**Patches.** 17, applied with `patch -p1` after unpacking (`spikes/kde/patches/`). The four from
vcpkg are from microsoft/vcpkg at `c0706c6ec04ffaa774f72da8d661935ae65848b3`; the rest were
written for the spike.

| Patch                                                                                                                         | Source                                                               | Why                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kirigami-01-vcpkg-fix-static-dependencies.patch`                                                                             | vcpkg `ports/kirigami/fix-static-dependencies.patch`                 | KF6KirigamiPlatformConfig finds QuickControls2 (and DBus) for its static library                                                                                                                                                                                                                                                                     |
| `ki18n-01-vcpkg-fix-qml-dependencies.patch`                                                                                   | vcpkg `ports/ki18n/fix-qml-dependencies.patch` (applies with fuzz 2) | KF6I18nConfig finds Qt Qml for the static QML module                                                                                                                                                                                                                                                                                                 |
| `kiconthemes-01-vcpkg-export-qml-modules.patch`                                                                               | vcpkg `ports/kiconthemes/export-qml-modules.patch`                   | exports the static QML module and finds its dependencies                                                                                                                                                                                                                                                                                             |
| `kcolorscheme-01-vcpkg-fix-static-dependencies.patch`                                                                         | vcpkg `ports/kcolorscheme/fix-static-dependencies.patch`             | KF6ColorSchemeConfig finds its static dependencies                                                                                                                                                                                                                                                                                                   |
| `kirigami-02-no-qml-network.patch`                                                                                            | own                                                                  | Kirigami 6.32's `Icon` calls `QQmlEngine::networkAccessManager()` and includes `QNetworkReply` unconditionally, so it does not compile against a Qt built with `-DFEATURE_qml_network=OFF`; the patch guards remote icon loading with `QT_CONFIG(qml_network)`                                                                                       |
| `ki18n-02-static-linktarget.patch`, `kiconthemes-02-static-linktarget.patch`, `qqc2-desktop-style-02-static-linktarget.patch` | own                                                                  | these `ecm_add_qml_module` calls give no `INSTALLED_PLUGIN_TARGET`, so the installed `qmldir` names the plugin target without its `KF6::` namespace and qmlimportscanner cannot link it ("module org.kde.desktop plugin org_kde_desktop not found"); each adds `INSTALLED_PLUGIN_TARGET KF6::<target>`                                               |
| `sonnet-01-static-qml-module.patch`                                                                                           | own                                                                  | Sonnet's QML module (imported by the desktop style's text fields) is not exported at all; adds `EXPORT KF6SonnetTargets`, the link target, and finds Qt Quick                                                                                                                                                                                        |
| `qqc2-desktop-style-01-static.patch`                                                                                          | own                                                                  | exports the three static QML modules, builds the Kirigami platform plugin `org.kde.desktop` as a static Qt plugin and exports it, finds the dependencies in the package configuration                                                                                                                                                                |
| `breeze-01-static-style.patch`                                                                                                | own                                                                  | builds the `breeze6` QStyle as a static Qt plugin, exports it (with the `breezecommon6` object library) as `Breeze::breeze6`, makes KCMUtils optional                                                                                                                                                                                                |
| `plasma-integration-01-static-theme.patch`                                                                                    | own                                                                  | builds `KDEPlasmaPlatformTheme6` as a static Qt plugin, exports it as `KDE::KDEPlasmaPlatformTheme6` with a new `PlasmaIntegrationConfig.cmake`                                                                                                                                                                                                      |
| `kguiaddons-01-qt-wayland-wrappers.patch`                                                                                     | own (Linux)                                                          | KGuiAddons generates its own wrappers for the core Wayland protocol and wlr-data-control, which Qt's WaylandClient also generates; in one static program lld reports duplicate `QtWayland::wl_registry::…` symbols. The patch uses Qt's private headers (`QtWaylandClient/private/qwayland-wayland.h`) and links `Qt6::WaylandClientPrivate` instead |
| `kiconthemes-03-no-engine-module-when-static.patch`                                                                           | own                                                                  | `KIconEnginePlugin` is a loadable `MODULE`, which cannot be linked from static libraries; a static build leaves it out                                                                                                                                                                                                                               |
| `kwindowsystem-01-no-wayland-module-when-static.patch`                                                                        | own (Linux)                                                          | KWindowSystem's Wayland back end is a loadable `MODULE` as well; a static build leaves it out                                                                                                                                                                                                                                                        |
| `kirigami-addons-01-internal-contains.patch`                                                                                  | own (found on Windows)                                               | Kirigami and Kirigami Addons each define a global `contains(const QString &, QChar::Script)` in `nameutils.cpp`; MSVC's linker loads both and stops on LNK2005 (Apple's linker and lld did not load both). Makes Kirigami Addons' copy `static`                                                                                                      |
| `breeze-icons-01-no-dark-check-on-windows.patch`                                                                              | own (Windows)                                                        | `generate-symbolic-dark` keeps each symbolic link with `QFile::link`, which on Windows writes a shell shortcut under the icon's `.svg` name; the step that reads the dark icons back stops on an XML error. The dark icons are not in the resource, so the check is left out on Windows                                                              |

vcpkg's ki18n `use-cmake-intl.patch` was not needed: libintl was passed as `LibIntl_LIBRARIES`
and `LibIntl_INCLUDE_DIRS` (Homebrew's gettext on macOS, vcpkg's `gettext[tools]` on Windows,
glibc on Linux).

Build changes that need no patch:

- karchive: `-DWITH_BZIP2=OFF -DWITH_LIBLZMA=OFF -DWITH_LIBZSTD=OFF -DWITH_OPENSSL=OFF`; it then
  needs only zlib. On Windows vcpkg names its static zlib `libzs.lib`, which FindZLIB does not
  try, so `ZLIB_LIBRARY` and `ZLIB_INCLUDE_DIR` are passed, to karchive and to every project that
  finds KF6Archive's package (the probe included).
- kstatusnotifieritem needs `-DWITHOUT_X11=ON`: it finds the X11 headers itself and includes
  `KWindowInfo`, which a KWindowSystem without X11 does not install.
- sonnet was built with `-DSONNET_NO_BACKENDS=ON` (the spike did not test the Hunspell back end).
- KDE's i18n macros require `msgfmt` and `msgmerge` even with `KF_SKIP_PO_PROCESSING=ON`, on
  `PATH` for every project that finds KF6I18n's package.
- On Linux, KWindowSystem 6.32 needs wayland-protocols 1.46 or later; Ubuntu 24.04 has 1.34, so
  wayland-protocols 1.50 was built from its release tarball with Meson. The KIO chain needs flex,
  bison, gperf, libmount and libssl-dev.
- On Windows, breeze-icons must be unpacked with its symbolic links as native NTFS links
  (`MSYS=winsymlinks:nativestrict`, 8,442 links); its resource generator turns links into aliases
  and stops on two identical files otherwise.
- On Windows, ECM packs Kirigami's application template with the first GNU tar it finds, and
  Git's tar reads `D:` in the path as a remote host; `-D_tar_executable=C:/Windows/System32/tar.exe`
  makes ECM fall back to `cmake -E tar`.
- Many KF6 package files do not `find_dependency` the packages their static link interface names,
  because a shared build never needs it. On Linux (run 48245947255): KF6ConfigWidgets,
  KF6GuiAddons, KF6KIO and KF6KirigamiPlatform miss `Qt6::GuiPrivate`; KF6IconThemes misses
  `KF6::ConfigGui` and `Qt6::GuiPrivate`; KF6JobWidgets misses `KF6::Notifications` and
  `KF6::WidgetsAddons`; KF6KirigamiAddons misses ten KF6 targets; PlasmaIntegration misses twelve.
  The spike passes `cmake/find-installed.cmake` as `CMAKE_PROJECT_INCLUDE` to every Linux KDE
  build and to the probe; it runs `find_package` for every installed `KF6*` and Breeze package.
  On macOS and Windows the probe names its packages directly.

**What later tasks must do.**

- Carry the 17 patches as the platform's patch set, with the two that leave modules out
  (`kiconthemes-03`, `kwindowsystem-01`) replaced by patches that port `KIconEnginePlugin` and
  KWindowSystem's Wayland back end to static Qt plugins, reusing Qt's Wayland protocol wrappers
  as `kguiaddons-01` does.
- Give every Linux KDE build and every consumer's probe something that finds the installed KF6
  packages (`find-installed.cmake`), or patch the package files above.
- Link the Rust program from a CMake probe's file-API reply: every link fragment, every object
  source, every interface C++ source, and the include directories and definitions. Use cxx-qt's
  `link_qt_object_files` for nothing else.
- Name the KDE non-QML plugins with `Q_IMPORT_PLUGIN` in C++: `StylePlugin`,
  `KirigamiPlasmaFactory`, `KdePlatformThemePlugin` (Linux), and the ported icon engine and
  Wayland plugins. Call `KIconTheme::initTheme()` before creating the application.
- On Linux, name libc++ on the Rust link line.
- On Linux, build Qt with OpenSSL loaded at run time, since plasma-integration brings KIO.
- On Windows, unpack breeze-icons with native symbolic links, and carry the two Windows patches.
- Set `QT_QPA_FONTDIR` for offscreen runs on Windows.
- Static linking must be built and tested on all three systems from the start: MSVC found a
  duplicate symbol that Apple's linker and lld never loaded.

## Item 2: QtPdf

**Question.** Can QtPdf be built statically on every runner from the Qt WebEngine sources with
WebEngine itself off? What does it need (Node.js, html5lib), how long does it take and how much
disk does it use? Does it fail on Windows arm64?

**Runners.** All five.

**Commands.** `spike/media` at `f39b01d` (QtPdf on four runners) and `f416d83` (windows-2025),
re-run at the last commit `9f1af66`. `qt-base.sh` builds a static Qt 6.12.1 (qtbase,
qtshadertools, qtdeclarative; bundled zlib, png, jpeg, freetype, harfbuzz, pcre2,
double-conversion; xcb, xlib, openssl, sql and icu off; on Linux also wayland and fontconfig off).
`qtpdf.sh` then configures Qt WebEngine as a module against that prefix:

```sh
cmake -S "$SRC" -B "$BLD" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DCMAKE_INSTALL_PREFIX="$PREFIX" -DCMAKE_PREFIX_PATH="$PREFIX" \
  -DQT_BUILD_EXAMPLES=OFF -DQT_BUILD_TESTS=OFF -DQT_GENERATE_SBOM=OFF \
  -DFEATURE_qtwebengine_build=OFF -DFEATURE_qtpdf_build=ON \
  -DFEATURE_qtpdf_widgets_build=OFF -DFEATURE_qtpdf_quick_build=ON "${LIBCXX_ARGS[@]}"
cmake --build "$BLD" && cmake --install "$BLD"
```

`pdfcheck/` links `Qt6::Gui`, `Qt6::Pdf` and the offscreen platform plugin, loads a hand-made
one-page PDF without an xref table (so pdfium's repair path runs) and renders it to 100×100.

Compilers: LLVM 23.1.5 with static libc++ on Linux; AppleClang 21.0.0 (Xcode 26.6, SDK 26.5,
deployment target 15.0) on macOS; MSVC 19.52.37029 (toolset 14.52.37025, SDK 10.0.26100.0) with
Qt's default `/MD` runtime on Windows.

**Result.** QtPdf builds on every runner, and the static check renders the page
(`load=0 pages=1 image=100x100 centre=#ffff0000`): run 48230708773 for macOS, both Linux runners
and windows-11-arm; run 48235326082 for windows-2025; all five again in run 48249921939.

- **There is no Qt 6.12.1 qtwebengine tarball.** Qt WebEngine and QtPdf are a separate product
  with their own version line. The current one is Qt WebEngine 6.140.0 (Chromium 140), which
  builds against Qt 6.12.1: `https://download.qt.io/official_releases/qtwebengine/6.140/6.140.0/src/qtwebengine-everywhere-src-6.140.0.tar.xz`,
  sha256 `82352854a1d01dfe6abeefaf023554e4722c1d7df48ba3ce0078f6c0a9c7e1a3`, 582 MB, unpacking
  to 4.0–4.2 GB. Qt's announcements say later WebEngine versions raise compiler minimums and need
  Rust; `webengine_rust_build` is off in 6.140.0.
- **Node.js, html5lib, gperf, bison and flex are not needed.** In 6.140.0's `configure.cmake`
  they are checks of the WebEngine module only; the configure summary lists them under
  "QtWebEngine won't be built" and builds QtPdf anyway (as it does with "Static build is not
  supported"). The Linux container had no Node.js; html5lib was installed nowhere. QtPdf needs
  Python 3.8 or later, Ninja 1.7.2 or later, pkg-config on Linux, and MSVC toolset 142 or later.
- **macOS accepts only AppleClang.** With LLVM 23.1.5, configure stops with `Feature
  "qtpdf_build": Forcing to "ON" breaks its condition` ("Clang compiler is not supported"); the
  check accepts `APPLE AND CMAKE_CXX_COMPILER_ID STREQUAL AppleClang`. The same run with
  `/usr/bin/clang` and `/usr/bin/clang++` builds, and the AppleClang-built QtPdf links into an
  LLVM-built Qt program. On macOS LLVM's own libc++ headers must not be used: Qt built with them
  fails to link against the system libc++ (undefined `std::__bad_variant_access_with_msg`).
- **Linux: gn ignores `CXXFLAGS` and `LDFLAGS`.** Qt builds gn as an ExternalProject whose
  `gen.py` passes only the compiler, so libc++ never reaches it (`cannot find -lstdc++`, then
  `'iterator' file not found`). A `clang++.cfg` beside LLVM's `clang++`, read by clang on every
  call, fixes it:

  ```text
  -stdlib=libc++
  --start-no-unused-arguments
  -fuse-ld=lld -rtlib=compiler-rt -unwindlib=libunwind -static-libstdc++ -static-libgcc
  -Wl,-Bstatic -lc++abi -Wl,-Bdynamic
  --end-no-unused-arguments
  ```

  Chromium's own build then follows Qt's `FEATURE_stdlib_libcpp`.

- **Linux: Chromium's base asks pkg-config for `dbus-1`** even for QtPdf; gn fails without it
  (the spike installed `libdbus-1-dev`).
- **Linux: the installed QtPdf points into its build directory.** `Qt6PdfTargets.cmake`
  (`INTERFACE_LINK_LIBRARIES`) and `libQt6Pdf.prl` name `@<build>/src/pdf/Release/<arch>/QtPdf_ldir.rsp`
  and `QtPdf_libs.rsp`; once the build directory is gone, linking fails (run 48229157950).
  `QtPdf_libs.rsp` holds ` -latomic` and `QtPdf_ldir.rsp` is empty. The spike copies both to
  `lib/cmake/Qt6Pdf/rsp/` and rewrites the references to `${_IMPORT_PREFIX}/lib/cmake/Qt6Pdf/rsp/`
  (`f39b01d`). On macOS (a framework) and Windows no installed file names the build directory.
- **Windows: configure reads a feature the installed qtbase does not export.** QtPdf's
  `pdf-static-runtime` feature tests `QT_FEATURE_static_runtime`, which qtbase 6.12.1 defines
  (`EMIT_IF WIN32`) but does not export: `Attempting to evaluate feature static_runtime but its
  definition is missing` (windows-11-arm, run 48229157950). `-DQT_FEATURE_static_runtime=OFF`,
  matching the `/MD` qtbase it was built against, makes configure pass, and the build succeeds.
  QtPdf was not built against the hybrid-runtime qtbase of item 1.
- `webengine_jumbo_build` is on by default; with it QtPdf takes 4 to 22 minutes.

**What later tasks must do.**

- Pin Qt WebEngine as its own component with its own version (6.140.0), moved by Renovate on its
  own, not tied to Qt's version.
- Build QtPdf as its own layer after Qt, with the options above. Install no Node.js, html5lib,
  gperf, bison or flex for it.
- On macOS, build it with AppleClang from the pinned Xcode, with the variant's flags minus LTO,
  and never put LLVM's `include/c++` on the include path.
- On Linux, make the toolchain's flags reach gn through a `clang++.cfg`; give gn `dbus-1` through
  pkg-config; after installing, rewrite the two `@…rsp` references and keep the `.rsp` files in
  the prefix.
- On Windows, pass `-DQT_FEATURE_static_runtime` explicitly, and check that `Qt6Pdf.lib` carries
  the same C runtime as `WINDOWS_CRT` (`RuntimeLibrary=MT_StaticRelease`), since this
  combination was not built.
- On windows-2025, build on `D:`.

## Item 3: static decode-only FFmpeg in Qt Multimedia

**Question.** Can Qt Multimedia 6.12.1 be built against a static, decode-only FFmpeg with
`-DQT_DEPLOY_FFMPEG=OFF`? What do `libQt6FFmpegMediaPluginImpl.prl` and the CMake targets record
about FFmpeg's location, and what rewrite makes them relocatable?

**Runners.** `ubuntu-26.04` and `windows-11-arm`.

**Commands.** `spike/media`, `media.sh` at `1c95fa2` (the Windows inspection fix is `6f39ca3`,
the passing Windows run `f416d83`). FFmpeg 9.0.3 (`ffmpeg-9.0.3.tar.xz`, sha256
`ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da`; Qt Multimedia 6.12.1's
documentation names 9.0.2) is installed into the same prefix as Qt:

```sh
./configure --prefix="$PREFIX" --enable-static --disable-shared --enable-pic \
  --disable-programs --disable-doc --disable-debug --disable-avdevice --disable-avfilter \
  --disable-encoders --disable-muxers --disable-network --disable-autodetect \
  --disable-gpl --disable-nonfree --disable-version3
```

Linux adds the LLVM 23.1.5 tools as `--cc/--cxx/--ar/--ranlib/--nm`,
`--extra-ldflags=-fuse-ld=lld --enable-vaapi --enable-libdrm`, and `--x86asmexe=nasm` on x64.
Windows arm64 adds `--toolchain=msvc --target-os=win64 --arch=aarch64 --enable-d3d11va
--enable-dxva2`, run from MSYS2 with `/usr/bin/link.exe` removed (it hides MSVC's) and
gas-preprocessor.pl (pinned commit) driving `armasm64.exe`. Qt Multimedia:

```sh
cmake -S qtmultimedia-everywhere-src-6.12.1 -B "$BLD" <common options> \
  -DFEATURE_ffmpeg=ON -DFFMPEG_DIR="$PREFIX" -DQT_DEPLOY_FFMPEG=OFF \
  -DFEATURE_spatialaudio=OFF -DFEATURE_quick3d=OFF   # Linux also: -DFEATURE_gstreamer=OFF -DFEATURE_pipewire=OFF
```

`mmcheck/` links `Qt6::Multimedia` with the FFmpeg and offscreen plugins, decodes an 800-frame WAV
with `QAudioDecoder`, and prints `QMediaFormat`'s decode lists. The prefix is then moved and the
check rebuilt against it four times (see the table below).

**Result.** Both succeed: ubuntu-26.04 in runs 48230051224 and 48232121119, windows-11-arm in
run 48235326082. Qt reports "FFmpeg ... yes" (and on Windows "WASAPI ... yes"); the static check
decodes all 800 frames. Windows arm64 builds FFmpeg with NEON assembly. On Linux Qt wants
pulseaudio (or pipewire) development files before it accepts FFmpeg (`libpulse-dev` was
installed). Archive sizes on Linux: libavcodec.a 20 MB, libavformat.a 3.2 MB, libavutil.a 1.4 MB,
libswscale.a 2.5 MB, libswresample.a 0.2 MB.

What the installed files record (FFmpeg in Qt's prefix):

- `lib/libQt6FFmpegMediaPluginImpl.prl` and `plugins/multimedia/libffmpegmediaplugin.prl` name the
  archives as `$$[QT_INSTALL_LIBS]/libavformat.a` and so on: no absolute path, but only because
  FFmpeg sits in Qt's prefix.
- `Qt6FFmpegMediaPluginImplPrivateTargets.cmake` links `FFmpeg::avformat` and the rest, which a
  consumer's `find_package(Qt6)` re-creates through Qt's `FindFFmpeg.cmake` from `FFMPEG_DIR`.
- `lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake`
  sets `FFMPEG_DIR` from `__qt_initially_configured_ffmpeg_dir`, an absolute path.
- `mkspecs/modules/qt_lib_multimedia_private.pri` holds `QMAKE_INCDIR_FFMPEG` and
  `QMAKE_LIBS_FFMPEG` with absolute paths.
- FFmpeg's five `.pc` files hold absolute `prefix=`, `libdir=`, `includedir=` (on Windows as MSYS2
  paths, `/c/w/prefix`).
- `lib/cmake/Qt6BuildInternals/QtBuildInternalsExtra.cmake` holds `qtbi_orig_prefix`, Qt's own
  record of its build prefix, used only when building more Qt modules against the prefix.

| Case                                               | FFmpeg linked                                | Decodes |
| -------------------------------------------------- | -------------------------------------------- | ------- |
| 1. moved, nothing at the old path                  | the moved copy (search fallback)             | yes     |
| 2. moved, empty directory at the old path          | the moved copy                               | yes     |
| 3. moved, a copy of FFmpeg at the old path         | **the stale copy at the old path, silently** | yes     |
| 4. moved and rewritten, copy still at the old path | the moved copy                               | yes     |

The three rewrites, run after install (`rewrite()` in `media.sh`):

```sh
sed -i "s|\"$OLD\"|\"\${CMAKE_CURRENT_LIST_DIR}/../../..\"|" \
  lib/cmake/Qt6FFmpegMediaPluginImplPrivate/Qt6FFmpegMediaPluginImplPrivateDependencies.cmake
sed -i "s|$OLD|\${pcfiledir}/../..|g" lib/pkgconfig/libav*.pc lib/pkgconfig/libsw*.pc
sed -i "s|$OLD/|\$\$[QT_INSTALL_PREFIX]/|g" mkspecs/modules/qt_lib_multimedia_private.pri
```

After them no FFmpeg-related file names the old prefix; only `QtBuildInternalsExtra.cmake` does.

Other facts:

- **`QMediaFormat` reports nothing decodable** with a decode-only FFmpeg ("0 file formats, 0 audio
  codecs, 0 video codecs"): Qt 6.12.1's FFmpeg back end fills its decode lists from the encoders
  it finds. Decoding itself works.
- **VAAPI is linked directly.** With a static FFmpeg Qt makes no FFmpeg stubs; the check program
  has `libva.so.2`, `libva-drm.so.2` and `libdrm.so.2` as NEEDED entries, so they are hard
  run-time dependencies.
- **glib comes from qtbase**, which detected it because nothing turned it off. The Linux check's
  NEEDED list: libdrm, libva-drm, libva, libpulse, libatomic, libgobject-2.0, libgio-2.0, libGL,
  libEGL, libresolv, libm, libglib-2.0, libgthread-2.0, libc, ld-linux.

**What later tasks must do.**

- Install FFmpeg into the same prefix as Qt; build Qt Multimedia with `-DFEATURE_ffmpeg=ON
  -DFFMPEG_DIR=<prefix> -DQT_DEPLOY_FFMPEG=OFF`; on Linux provide the pulseaudio development files.
- Run the three rewrites on every platform before packing, then let the relocation check confirm
  that no file names the build prefix. `QtBuildInternalsExtra.cmake` still does after them, so it
  needs its own rewrite or a fixed prefix path in every layer job.
- Never use `QMediaFormat`'s lists to decide what can be played; keep the list of decoders FFmpeg
  was configured with.
- Decide whether VAAPI is wanted, now that it makes libva a hard dependency, and whether qtbase
  turns glib off (`-DFEATURE_glib=OFF`).
- On Windows, build FFmpeg from MSYS2 with MSVC; on arm64 with gas-preprocessor for NEON.

## Item 4: libc++ in LLVM's Linux release archives

**Question.** Do LLVM 23.1.5's Linux X64 and ARM64 release archives contain `libc++.a`,
`libc++abi.a` and `libunwind.a` built with PIC? Which sanitizer runtimes are there? How are the
archives signed? How big are they unpacked?

**Runners.** `ubuntu-26.04` and `ubuntu-26.04-arm` in the pinned container; the macOS-ARM64
archive on `macos-26`.

**Commands.** `spike/llvm`, `spikes/llvm/llvm-archive.sh`; runs 48221777097 (`c681091`), 48222558370
(`9403243`) and 48223405174 (`8c645cd`).

```sh
curl -fsSLO https://github.com/llvm/llvm-project/releases/download/llvmorg-23.1.5/LLVM-23.1.5-Linux-X64.tar.zst
# also .tar.zst.sig, .tar.zst.jsonl and https://releases.llvm.org/release-keys.asc
gpg --import release-keys.asc && gpg --verify LLVM-23.1.5-Linux-X64.tar.zst.sig LLVM-23.1.5-Linux-X64.tar.zst
gh attestation verify LLVM-23.1.5-Linux-X64.tar.zst --repo llvm/llvm-project \
  --bundle LLVM-23.1.5-Linux-X64.tar.zst.jsonl \
  --signer-workflow llvm/llvm-project/.github/workflows/release-binaries.yml
tar -C llvm --strip-components=1 -I 'zstd -d --long=31' -xf LLVM-23.1.5-Linux-X64.tar.zst
llvm-readelf -r <member>; llvm-readelf -n <member>; llvm-nm <member> | grep __stack_chk_fail
ld.lld -shared --whole-archive libc++.a libc++abi.a libunwind.a --no-whole-archive \
  --allow-shlib-undefined --unresolved-symbols=ignore-all --no-dependent-libraries
```

**Result.**

- **Present and PIC.** `lib/<triple>/` holds `libc++.a` (55 members), `libc++abi.a` (18),
  `libunwind.a` (9), `libc++experimental.a`, the `.so` files and `libc++.modules.json`; headers
  in `include/c++/v1` with a per-target `__config_site`. Members are ELF objects, not bitcode, with
  no relocation that needs non-PIC code; all three link whole into a shared object. A PIE linking
  them statically with `-rtlib=compiler-rt -unwindlib=libunwind` runs and needs only `libc.so.6`,
  `libm.so.6` and the loader. An ASan program against them also runs.
- **Not hardened.** None of the 82 members carries a GNU property note (no IBT/SHSTK on x64, no
  BTI/PAC on arm64), and none calls `__stack_chk_fail`. A test PIE built with
  `-fcf-protection=full` against them ends up with no GNU property note at all: the prebuilt
  runtime removes the marking from the whole binary. `__config_site` sets hardening mode none.
- **Sanitizer runtimes** in `lib/clang/23/lib/<triple>/`: asan (static, shared, `_cxx`,
  `-preinit`), ubsan_standalone, ubsan_minimal, lsan, msan, tsan, hwasan, dfsan, memprof, nsan,
  rtsan, tysan, cfi, safestack, scudo_standalone, gwp_asan, fuzzer, profile, xray, builtins,
  `crtbegin.o`/`crtend.o` and the rest, on both architectures. macOS: asan, lsan, ubsan as
  `_osx_dynamic.dylib`, `fuzzer_osx`, `ubsan_minimal_osx`, builtins.
- **Two signatures per archive.** A detached OpenPGP signature (`.sig`, Ed25519, SHA-512, key
  `FFB3 3689 80F3 E6BB 5737 145A 316C 56D0 64CA CBA5`, in `release-keys.asc`), and a Sigstore
  bundle (`.jsonl`) with SLSA provenance v1 whose certificate names
  `llvm/llvm-project/.github/workflows/release-binaries.yml@refs/tags/llvmorg-23.1.5`. Both
  verify. `llvm-project-23.1.5.src.tar.xz` is signed the same way.
- **zstd window.** The `.tar.zst` archives use a 1 GiB window (2^30). Plain `zstd -d` refuses them
  ("Window size larger than maximum"); `--long=30` or more decodes them.
- **Size.** About 12 GB unpacked on Linux (`bin/` 9 GB), 7.6 GiB on macOS. Downloads: 1.20 GB
  (Linux X64 `.tar.zst`), 1.10 GB (Linux ARM64), 0.87 GB (macOS ARM64); each `.tar.xz` is
  about two thirds larger.

**What later tasks must do.**

- Pin each platform's `.tar.zst` by sha256; verify its OpenPGP signature against a pinned key and
  its Sigstore bundle with `gh attestation verify --bundle … --signer-workflow
  llvm/llvm-project/.github/workflows/release-binaries.yml`; unpack with `zstd -d --long=31`.
- **On Linux, build libc++, libc++abi and libunwind from `llvm-project-23.1.5.src.tar.xz`** with
  the release's own clang (`-S runtimes -DLLVM_ENABLE_RUNTIMES="libcxx;libcxxabi;libunwind"`),
  static, PIC, at the baseline CPU level, with the platform's hardening (`-fcf-protection=full` or
  `-mbranch-protection=standard`, `-fstack-protector-strong`, `-fstack-clash-protection`,
  `_FORTIFY_SOURCE=3`) and `LIBCXX_HARDENING_MODE=fast`, and ship those in place of the prebuilt
  ones. Whether the ASan variants also get an instrumented libc++ is the builder's call.
- Copy only the tools the platform uses out of `bin/` (clang, lld, llvm-ar, llvm-nm,
  llvm-ranlib, llvm-objcopy, llvm-readobj, llvm-strip, llvm-symbolizer), to keep the layer small.
- Check the final binary for the GNU property note on Linux: only that shows a runtime that
  removed it.

## Item 6: time and disk

**Question.** How long does each heavy build take, and how much disk does it use at its peak, on
each runner? Where must the Qt layer be split to stay under 330 minutes on the slowest runner? Does
Linux x64's `/mnt` give extra disk?

**Runners.** All five. **Commands.** `step` in `spikes/kde/lib.sh` (`caaee80`) and `measure` in
`spikes/media/common.sh` (`9f1af66`) wrap every heavy step: wall time, and the used space of the
work file system sampled every 5 or 10 seconds ("peak" is the highest sample minus the value at
the step's start). Build directories are deleted after each module, so peaks do not add up. The
KDE spike logs MB, the media spike MiB; the 5% difference changes no conclusion.

Every build below is Release without LTO, without debug information and without sanitizers.
Where both spikes built the same module, both figures are given (KDE spike / media spike); they
ran on different hosts behind the same label and with slightly different Qt features.

### macos-26

3 cores, 7 GiB, 95–96 GiB free.

| Step                                  |                                                       Wall time |             Peak disk |
| ------------------------------------- | --------------------------------------------------------------: | --------------------: |
| LLVM macOS archive: download / unpack |                                                   8–12 s / 25 s |      7.6 GiB unpacked |
| qtbase                                |                                                   447 s / 712 s |  2,281 MB / 2,293 MiB |
| qtshadertools                         |                                                     45 s / 69 s |        99 MB / 71 MiB |
| qtsvg                                 |                                                            19 s |                 83 MB |
| qtdeclarative                         |                                                 831 s / 1,421 s |  8,143 MB / 9,302 MiB |
| QtPdf unpack                          |                                                           106 s |             4,882 MiB |
| QtPdf build (AppleClang)              |                                                       580–675 s |             1,531 MiB |
| KDE libraries, 17 packages            | 1,143 s (19 min); largest kirigami-addons 234 s, kirigami 216 s | 134 MB (breeze-icons) |
| The cxx-qt program                    |                                                       155–167 s |                284 MB |

Prefix after Qt and KDE: 730 MB. Installed Qt base: 578 MB, 595 MB with QtPdf.

### ubuntu-26.04

4 cores, 15 GiB, 86–91 GB free.

| Step                                      |                                        Wall time |            Peak disk |
| ----------------------------------------- | -----------------------------------------------: | -------------------: |
| LLVM Linux-X64 archive: download / unpack |                                 5–13 s / 57–59 s |     12.4 GB unpacked |
| qtbase                                    |                                    439 s / 538 s | 3,372 MB / 2,779 MiB |
| qtshadertools                             |                                      42 s / 53 s |     103 MB / 102 MiB |
| qtsvg                                     |                                             15 s |                75 MB |
| qtdeclarative                             |                                    725 s / 999 s | 7,054 MB / 8,508 MiB |
| qtwayland                                 |                                             62 s |             1,359 MB |
| QtPdf unpack                              |                                             48 s |            4,216 MiB |
| QtPdf build                               |                                        237–298 s |            1,270 MiB |
| FFmpeg                                    |                                        104–143 s |              186 MiB |
| Qt Multimedia                             |                                          53–74 s |          465–533 MiB |
| KDE libraries, 33 packages                | 20 min; largest kio 197 s, kirigami-addons 167 s |         168 MB (kio) |
| The cxx-qt program                        |                                            127 s |               325 MB |

Prefix after Qt and KDE: 1,390 MB (the KIO chain doubles the KDE part against macOS).

### ubuntu-26.04-arm

4 cores, 15 GiB, 104–106 GB free. Only the media spike built here.

| Step                                        |      Wall time |        Peak disk |
| ------------------------------------------- | -------------: | ---------------: |
| LLVM Linux-ARM64 archive: download / unpack | 15–18 s / 42 s | 12.0 GB unpacked |
| qtbase                                      |          359 s |        2,739 MiB |
| qtshadertools                               |           43 s |           99 MiB |
| qtdeclarative                               |          693 s |        8,479 MiB |
| QtPdf unpack                                |           37 s |        4,216 MiB |
| QtPdf build                                 |      258–259 s |        1,253 MiB |

### windows-2025

4 cores; `C:` 27–30 GB free, `D:` 147 GB free.

| Step                              |                                             Wall time |              Peak disk |
| --------------------------------- | ----------------------------------------------------: | ---------------------: |
| qtbase                            |                   1,905 s / 1,924 s (1,763 s on `C:`) |   7,423 MB / 7,820 MiB |
| qtshadertools                     |                                         173 s / 174 s |       375 MB / 374 MiB |
| qtsvg                             |                                                  41 s |                 878 MB |
| qtdeclarative                     |                                     3,058 s / 3,307 s | 33,988 MB / 40,317 MiB |
| qtdeclarative on `C:`             |    **failed at 2,809 s: disk full** (run 48222532557) |             29,889 MiB |
| QtPdf unpack                      |                                                 222 s |              4,803 MiB |
| QtPdf build                       |                                             833–901 s |              2,261 MiB |
| vcpkg zlib and `gettext[tools]`   |                                               1,217 s |                      — |
| KDE libraries, 17 packages        | 22 min; largest kirigami-addons 338 s, kirigami 273 s |                 225 MB |
| The cxx-qt program                |                                             213–221 s |                 460 MB |
| C runtime experiment, per variant |                                             225–240 s |             292–387 MB |

Prefix after Qt and KDE: 1,513 MB. A fully cold job (Qt, vcpkg, KDE and the program in one job)
took about two and a half hours.

### windows-11-arm

4 cores; `C:` 124–125 GB free, `D:` 220 GB free.

| Step                              |                                Wall time |              Peak disk |
| --------------------------------- | ---------------------------------------: | ---------------------: |
| qtbase                            | 1,448 s (hybrid runtime) / 914 s (`/MD`) |   7,757 MB / 7,924 MiB |
| qtshadertools                     |                             138 s / 84 s |       390 MB / 385 MiB |
| qtsvg                             |                                     43 s |               1,173 MB |
| qtdeclarative                     |                        2,431 s / 1,741 s | 33,769 MB / 39,915 MiB |
| QtPdf unpack                      |                                    470 s |              5,246 MiB |
| QtPdf build                       |                            1,066–1,312 s |              2,685 MiB |
| FFmpeg                            |                                432–647 s |            631–660 MiB |
| Qt Multimedia                     |                                114–186 s |              3,143 MiB |
| C runtime experiment, per variant |                                194–204 s |             289–408 MB |

### Free disk and `/mnt`

- **`/mnt` gives nothing extra** on either Linux runner: it is a directory on the root file system
  (`findmnt /mnt` finds no mount; one 150 GB disk), and inside the container `/`, `/__w` and
  `/mnt` are one device. The root file system has 86–106 GB free.
- **windows-2025 must build on `D:`.** `C:` has 27–30 GB free and the static qtdeclarative build
  alone reaches 34–40 GB with MSVC. `D:` has 147 GB. The workspace (`GITHUB_WORKSPACE`,
  `RUNNER_TEMP`) is already on `D:`, but `%TEMP%` is on `C:`, so `TEMP` and `TMP` must be set to
  `RUNNER_TEMP`. windows-11-arm has room on both drives; using `D:` there too keeps one rule.
- macOS has 95–96 GiB free; it is the slowest runner by CPU among the clang builds, not by disk.
- GitHub documents 14 GB of disk per runner; every runner had far more free. The largest single
  step anywhere is qtdeclarative under MSVC, at about 40 GB.

### Where the Qt layer must be split

**Nowhere, on these numbers.** The slowest runner is windows-2025, not macOS: it is two to four
times slower than the clang runners on every Qt module. Its cold Qt layer, estimated from the
measured modules:

| Runner           | qtbase + qtshadertools + qtsvg + qtdeclarative (measured, slower figure) | + qtwayland, Qt Multimedia (measured or taken from the nearest runner) | + qtimageformats, qtspeech, qttranslations (not measured; allowance) | Estimated `qt` layer |
| ---------------- | -----------------------------------------------------------------------: | ---------------------------------------------------------------------: | -------------------------------------------------------------------: | -------------------: |
| windows-2025     |                                                         5,446 s (91 min) |                                                                  186 s |                                                               15 min |        about 110 min |
| windows-11-arm   |                                                         4,060 s (68 min) |                                                                  186 s |                                                               15 min |         about 86 min |
| macos-26         |                                                         2,221 s (37 min) |                                                                   74 s |                                                               10 min |         about 49 min |
| ubuntu-26.04     |                                                         1,605 s (27 min) |                                                                  136 s |                                                               10 min |         about 39 min |
| ubuntu-26.04-arm |                                                         1,110 s (19 min) |                                                                  136 s |                                                               10 min |         about 31 min |

These are Release builds without LTO, debug information or sanitizers. A Debug build (`/Zi`, full
debug information), a Windows `/GL` build and an ASan build are slower and larger; even at twice
the measured time, windows-2025's `qt` layer takes about 220 minutes, under the 330-minute job
limit. The host tools are a separate job, the `qt-tools` layer (qtbase, qtshadertools,
qtdeclarative and qttools' translation tools, built once per platform), which takes about as long
as the first column. ubuntu-26.04-arm's qtsvg, qtwayland and Qt Multimedia figures are
ubuntu-26.04's.

The proposal: keep `qt` as one layer. Task 16 records each `qt` job's time. If any job, most
likely `windows-x64-debug`, passes 200 minutes (60% of the limit), split after qtdeclarative:
`qt-base` (qtbase, qtshadertools, qtdeclarative, about 96% of the measured time) and `qt-rest`
(qtsvg, qtimageformats, qtwayland, qtmultimedia, qtspeech, qttranslations). The other layers are
far from the limit: QtPdf at most about 30 minutes (windows-11-arm, unpack and build), the KDE
libraries 20–22 minutes before translations, FFmpeg and Qt Multimedia under 15 minutes.

**What later tasks must do.**

- Keep one `qt` layer; record every `qt` job's time; split as above only past 200 minutes.
- Build on `D:` on both Windows runners, with `TEMP` and `TMP` on `D:`, and leave at least 50 GB
  free for qtdeclarative.
- Need no `/mnt` handling on Linux.
- Delete each build directory after its module.

## Item 8: the fuzz nightly's ASan runtime and C++ instrumented by LLVM 23

**Question.** Does the ASan runtime that rustc's dated nightly links into a cargo-fuzz target
accept a C++ static archive instrumented by LLVM 23.1.5's clang?

**Runner.** `ubuntu-26.04` in the pinned container. `nightly-2026-12-05` (rustc 1.102.0-nightly
61893d563 2026-12-04, LLVM 23.1.7), cargo-fuzz 0.13.2, libfuzzer-sys 0.4.13. The runtime rustc
links is `librustc-nightly_rt.asan.a`.

**Commands.** `spike/llvm`, `spikes/llvm/fuzz-asan.sh` and `spikes/llvm/fuzz-asan/`; passing in run
48222558370 (`9403243`). `cxx/oob.cpp` reads one element past a `std::vector<int>` of four when
the input starts with `OOB!`; the fuzz target calls it through `extern "C"`; `fuzz/build.rs` links
`liboob.a`, `libc++.a` and `libc++abi.a`.

```sh
clang++ -c -O1 -g -fno-omit-frame-pointer -fsanitize=address -stdlib=libc++ -fPIC oob.cpp
llvm-ar rcs liboob.a oob.o
cargo +nightly-2026-12-05 fuzz build oob
cargo fuzz run oob seeds/ -- -max_total_time=5 -seed=1
cargo fuzz run oob crash
```

**Result.** Yes, in all four variants.

| Variant | C++ archive                                      | Linker                  | Links | Runs                                           | ASan reports the read in C++ |
| ------- | ------------------------------------------------ | ----------------------- | ----- | ---------------------------------------------- | ---------------------------- |
| A       | ELF objects, `-fsanitize=address`                | system `cc` (GCC 13)    | yes   | yes, 2.8 M runs in 5 s                         | yes                          |
| B       | same                                             | LLVM 23.1.5 clang + lld | yes   | yes                                            | yes                          |
| C       | ThinLTO bitcode, ASan                            | LLVM 23.1.5 clang + lld | yes   | yes                                            | yes                          |
| D       | ELF objects, `-fsanitize=address,fuzzer-no-link` | LLVM 23.1.5 clang + lld | yes   | yes; libFuzzer found `OOB!` itself within 20 s | yes                          |

Each reports `heap-buffer-overflow` with frame #0 in `oob.cpp:20:10` and the allocation at
`oob.cpp:15`; no version mismatch, duplicate symbol or ODR report. The fuzz binary also needs
`libstdc++.so.6` and `libgcc_s.so.1`, because libfuzzer-sys compiles libFuzzer with the system
compiler; it sits beside the static libc++ without conflict.

**What later tasks must do.** Nothing changes: the ASan variants are built with the platform's
LLVM. zganda's fuzz workflow should check that the nightly's LLVM major equals the platform's
(an LLVM 24 nightly against an LLVM 23 platform was not tried). ThinLTO bitcode archives link
into fuzz targets only through lld, so zganda's fuzz builds use the platform's clang and lld when
the ASan variant ships bitcode.

## Toolchain selection

**Question.** On each Windows runner, how is one exact MSVC toolset and Windows SDK installed and
selected? On `macos-26`, which Xcode versions are installed, and does `xcode-select -s` select
one?

**Runners.** `windows-2025`, `windows-11-arm`, `macos-26`.

**Commands.** `spike/llvm`, `spikes/llvm/probe-windows.ps1` and `spikes/llvm/probe-unix.sh`; runs
48221342046 (`ad138ca`) and 48221777097 (`c681091`).

```powershell
$vsPath = (& $vswhere -latest -products * -format json | ConvertFrom-Json)[0].installationPath
& $vswhere -latest -products * -include packages -format json
Start-Process -FilePath $installer -Wait -PassThru -ArgumentList @(
  'modify', '--installPath', "`"$vsPath`"",
  '--add', 'Microsoft.VisualStudio.Component.VC.14.50.18.0.x86.x64',   # .ARM64 on arm64
  '--add', 'Microsoft.VisualStudio.Component.Windows11SDK.28000',
  '--quiet', '--norestart', '--nocache')
```

```bat
call "%VSPATH%\VC\Auxiliary\Build\vcvarsall.bat" x64 10.0.28000.0 -vcvars_ver=14.50.35717
echo %VCToolsVersion% %WindowsSDKVersion% %UCRTVersion%
```

**Result, Windows.** Both images carry Visual Studio Enterprise 2026 18.12.1 with MSVC toolsets
14.29.30133, 14.44.35207 and 14.52.37025 (the default), and Windows SDK 10.0.26100.0 (arm64 also
10.0.22621.0). The installer's catalog offers versioned toolset components for 14.29, 14.30 to
14.44 and 14.50, **but none for 14.51 or 14.52**: the default toolset comes from the unversioned
`Microsoft.VisualStudio.Component.VC.Tools.x86.x64` (or `.ARM64`), which moves with every Visual
Studio update. So the newest toolset cannot be pinned.

- `vs_installer.exe modify` with a versioned toolset and an SDK component works (448 s on x64,
  443 s on arm64, 3.7–3.9 GB of `C:`).
- `vcvarsall.bat <arch> <sdk> -vcvars_ver=<version>` selects a toolset and SDK, and a test
  program reports the expected `_MSC_FULL_VER` (195035740 for 14.50.35717, 195237029 for
  14.52.37025).
- **vcvarsall does not fail on a missing toolset.** With `-vcvars_ver=14.10` it prints an error,
  then "Environment initialized", returns errorlevel 0, and leaves `VCToolsVersion` empty and no
  `cl` on `PATH`. Whatever is selected must be checked after the call.
- Git's bash puts its own `link.exe` first on `PATH`; Cargo must be given MSVC's `link.exe` by
  full path (`CARGO_TARGET_<TRIPLE>_LINKER`) wherever Git's bash runs the build (found in the KDE
  spike).

Following the developer's decision, the platform uses the image's default toolset and SDK, with
no installer step. The commands that remain:

```bat
call "%VSPATH%\VC\Auxiliary\Build\vcvarsall.bat" x64     &rem arm64 on windows-11-arm
rem then fail unless VCToolsVersion and WindowsSDKVersion are both set, and record them
```

**Result, macOS.** `/Applications` holds Xcode 26.0.1, 26.1.1, 26.2, 26.3, 26.4.1, 26.5 and 26.6;
`Xcode.app` links to 26.6, the default. `sudo xcode-select -s /Applications/Xcode_<v>.app` switched
to each, and `xcodebuild -version`, `xcrun --sdk macosx --show-sdk-version` and `xcrun clang
--version` then reported that Xcode's values. 26.5 and 26.6 both carry macOS SDK 26.5, so the
identity is Xcode's version, not the SDK's.

| Xcode  | Build  | macOS SDK | Apple clang                   |
| ------ | ------ | --------- | ----------------------------- |
| 26.0.1 | 17A400 | 26.0      | 17.0.0 (clang-1700.3.19.1)    |
| 26.1.1 | 17B100 | 26.1      | 17.0.0 (clang-1700.4.4.1)     |
| 26.2   | 17C52  | 26.2      | 17.0.0 (clang-1700.6.3.2)     |
| 26.3   | 17C529 | 26.2      | 17.0.0 (clang-1700.6.4.2)     |
| 26.4.1 | 17E202 | 26.4      | 21.0.0 (clang-2100.0.123.102) |
| 26.5   | 17F42  | 26.5      | 21.0.0 (clang-2100.1.1.101)   |
| 26.6   | 17F113 | 26.5      | 21.0.0 (clang-2100.1.1.101)   |

**What later tasks must do.**

- Windows: no installer step and no MSVC or SDK pin. Enter the environment with
  `vcvarsall.bat <x64|arm64>`, fail unless `VCToolsVersion` and `WindowsSDKVersion` are set, and
  record both (with `_MSC_FULL_VER`) in the layer identity, the layer record and the SBOM. Give
  Cargo MSVC's `link.exe` by full path.
- macOS: pin the Xcode version, select it with `sudo xcode-select -s
  /Applications/Xcode_<v>.app` (or `DEVELOPER_DIR` for one step), and check `xcodebuild -version`
  against the pin.

## WINDOWS_CRT

**Question.** On `windows-11-arm`, a cxx-qt program is linked against the static Qt built with
Qt 6.12's hybrid C runtime option (`-DFEATURE_static_compiler_runtime=ON`). Which `/M` flag must
the C and C++ code use, and must Rust build with `+crt-static`, for the runtimes to agree?

**Runners.** `windows-11-arm` (MSVC 14.52, `HostARM64\arm64\link.exe`, Rust 1.100.1
`aarch64-pc-windows-msvc`), and the same on `windows-2025` with the same results.

**Commands.** `spike/kde`, `spikes/kde/crt.sh` and `spikes/kde/crt/` at `5dae96a` (run
48251402950; x64 at `fbce983`, run 48253712533). A cxx-qt crate (`link_qt_object_files` on)
whose C++ starts a `QCoreApplication`, throws and catches a `std::runtime_error` and prints Qt's
version, built three ways:

- `md`: Rust's default; the `cc` crate compiles the C++ `/MD`;
- `mt`: `RUSTFLAGS=-C target-feature=+crt-static`; the `cc` crate follows with `/MT`;
- `hybrid`: `+crt-static` plus `-C link-arg=/NODEFAULTLIB:libucrt.lib
  -C link-arg=/DEFAULTLIB:ucrt.lib`.

**Result.**

| Variant  | Links                                                                                                                     | Runs | C runtime DLLs imported                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------ |
| `md`     | no: 215 × LNK2038 `RuntimeLibrary` `MT_StaticRelease` (Qt) against `MD_DynamicRelease`, and LNK2005 against `msvcprt.lib` |      |                                                                                                  |
| `mt`     | yes                                                                                                                       | yes  | none (7.6 MB)                                                                                    |
| `hybrid` | yes                                                                                                                       | yes  | only the Universal CRT (`api-ms-win-crt-*-l1-1-0.dll`); no `vcruntime140` or `msvcp140` (7.4 MB) |

`dumpbin -directives Qt6Core.lib` shows on all 256 objects
`/FAILIFMISMATCH:RuntimeLibrary=MT_StaticRelease`, `/DEFAULTLIB:LIBCMT` and `/DEFAULTLIB:libcpmt`,
and nothing naming `ucrt`. The hybrid option's "dynamic Universal CRT" half is applied by Qt when
it links its own programs; a static library cannot pass it on, so the final link must ask for it.

Rust's `std::process::exit` ends a Windows process with `ExitProcess`, which does not flush the C
runtime's `stdout` buffer: C++ output written with `printf` before a Rust exit was lost until the
C++ called `fflush(stdout)`.

**The value.**

> **`WINDOWS_CRT` = `/MT`.** All C and C++ code is compiled `/MT` (CMake:
> `CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`), Debug included. Rust builds with
> `-C target-feature=+crt-static`. The final link of every program adds
> `/NODEFAULTLIB:libucrt.lib /DEFAULTLIB:ucrt.lib`, so the program takes the Universal CRT from
> the system and links the VC runtime statically.

**What later tasks must do.**

- The flags (Task 5) and the CMake recipe (Task 10) use `/MT` and `MultiThreaded` on Windows.
- Rust targets `*-pc-windows-msvc` build with `+crt-static`, set so that build scripts and the
  `cc` crate see it too, and the program's link adds the two `ucrt` arguments.
- C and C++ output is flushed before Rust exits the process.
