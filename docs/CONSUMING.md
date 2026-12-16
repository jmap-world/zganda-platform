# Consuming the platform

How an application builds against the platform's layers.

## Variants

Each platform is built in variants of three kinds, and each kind has one purpose. The flags of
every variant are written once, in [`src/flags.ts`](../src/flags.ts) (MSVC's switches in
[`src/msvc-flags.ts`](../src/msvc-flags.ts)); `toolchain/toolchain.json` in each prefix records
the flags its toolchain layer was built with. This section says what each kind is for and why
its flags are what they are; the code holds the exact list.

### Debug: daily development

- Lightly optimised (`-Og`; `/O1` with MSVC) with full debug information, so that a debugger
  shows the program as written and the program is still fast enough to use all day.
- Qt's and KDE's assertions are on (`QT_FORCE_ASSERTS`), and so is C's `assert`.
- Frame pointers are kept in every function, leaf functions too, in C, C++ and Rust
  (`-fno-omit-frame-pointer -mno-omit-leaf-frame-pointer`, `-Cforce-frame-pointers=yes`), so
  that `perf`, Instruments and other sampling profilers walk the stack without reading debug
  information.
- libc++ checks in its extensive hardening mode. On Windows the build takes MSVC's library
  hardening (`_MSVC_STL_HARDENING`) and the release C runtime (`/MT`); MSVC's debug iterators
  (`_ITERATOR_DEBUG_LEVEL=2`) would need the debug runtime, `/MTd`, and are not used.
- On Linux the debug information is compressed with zstd (`-gz=zstd`), which lld, gdb and lldb
  read, and describes every type a file uses (`-fstandalone-debug`), as clang does on macOS by
  default.
- The standard hardening of every variant, `_FORTIFY_SOURCE` included.

### ASan+UBSan: fuzzing and sanitizer test runs

- Linux only, at the baseline level of each processor.
- AddressSanitizer and UndefinedBehaviorSanitizer instrument every library, so a memory error
  inside Qt, KDE or a C library reached from a test or a fuzz target is reported where it
  happens. A program linking these layers links with `-fsanitize=address,undefined`.
- Every library carries the coverage instrumentation of libFuzzer
  (`-fsanitize=fuzzer-no-link`), so a fuzz target learns from the code it reaches inside them. A
  program that links no fuzzer still links and runs: the sanitizer runtime defines the coverage
  callbacks as weak functions that do nothing.
- `-O1` with full debug information, frame pointers, and no sibling-call optimisation, so that
  every frame appears in a report and a debugger can show variables where a sanitizer stops.
- Assertions are on: `QT_FORCE_ASSERTS`, C's `assert`, and libc++'s debug hardening mode, which
  prints the check that failed.
- No `_FORTIFY_SOURCE`: fortified calls go to glibc's checked functions, which AddressSanitizer
  does not intercept.
- UndefinedBehaviorSanitizer reports and continues. A fuzzer sets
  `UBSAN_OPTIONS=halt_on_error=1`, so that the first report stops the run and is kept as a
  crash.
- AddressSanitizer finds use of a stack variable after its function returned only when
  `detect_stack_use_after_return` is on, which is the default on Linux alone. A macOS ASan build,
  if one is ever made, sets `ASAN_OPTIONS=detect_stack_use_after_return=1`.

### Release: shipping, performance first

- `-O2` with ThinLTO; the C and C++ libraries ship as bitcode archives on macOS and Linux, and
  are optimised together with the application's Rust at its final link. On Windows `/O2 /GL`,
  linked with `/LTCG`.
- `NDEBUG`, so C's `assert` is compiled out, as in every upstream release build.
- Each function and global is put in a section of its own (`-ffunction-sections
  -fdata-sections`; `/Gy /Gw`), so that the final link drops what nothing uses and folds what is
  identical (`/OPT:REF,ICF`). On Linux the link folds identical code safely (`--icf=safe`), packs
  relative relocations (`-z pack-relative-relocs`) and merges strings that end another (`-O2`), and math
  functions do not set `errno` (`-fno-math-errno`), as on macOS by default.

The release rule:

> Release keeps only the hardening that costs about 1% or less AND that Chrome, Firefox, Apple
> and the major Linux distributions ship in their release builds. Release keeps no hardening
> beyond that. That is: stack protector strong, `_FORTIFY_SOURCE`, stack-clash protection, the
> CET, BTI and PAC marks, CFG, PIE, RELRO with bind-now, libc++'s fast hardening mode and MSVC's
> STL hardening. Release takes no `-ftrivial-auto-var-init`, no Spectre mitigations, no
> sanitizers and no assertions. The rule is applied from what those projects are known to ship;
> no flag is measured.

### CPU levels

- `x86-64-v2`, `x86-64-v3` and `armv8-a` are the architecture levels of those names.
- `armv8.2-a` adds RCpc (`FEAT_LRCPC`), whose load-acquire instruction (`LDAPR`) acquire loads
  of C++ and Rust atomics compile to: `-march=armv8.2-a+rcpc` and `+rcpc` in Rust's features on Linux, `/arch:armv8.2+rcpc` on
  Windows. Every Armv8.2-A core of a Linux or Windows machine has it except these, which run the
  `armv8-a` variant: NVIDIA Jetson Xavier (Carmel), HiSilicon Kunpeng 920 (TSV110), Samsung
  Exynos M4 and Fujitsu A64FX. Every processor Windows 11 on Arm supports has RCpc.
- Linux `armv8.2-a` C and C++ is tuned for the Neoverse N1 (`-mtune=neoverse-n1`). macOS keeps
  the M1 as the oldest processor it runs on (`-mcpu=apple-m1`) and is tuned for the M5
  (`-mtune=apple-m5`). Tuning orders instructions for a processor; it uses none that the level
  lacks.
- Rust code is not tuned: rustc's only option for it, `-Ztune-cpu`, is unstable. Rust takes the
  level's processor and features alone.

### The QML compilers and the JIT

The host's Qt in `qt-tools-rest` ships `qmlcachegen`, which compiles the bindings and functions
it can type to C++, and `qmltc`, which compiles a QML type to a C++ class, on every platform: an
application can compile its QML ahead of time wherever Qt allows.

The QML JIT stays at Qt's default. Qt builds it on Linux x64, Linux arm64 and Windows x64. On
macOS arm64 and Windows arm64 Qt has no JIT, and what is not compiled ahead of time runs in the
interpreter.

### Guidance for the application

- **No per-library `-O3`.** Under ThinLTO the final link's optimisation level decides the code
  generated for the bitcode, so an application that links with rustc at `opt-level = 3` gets O3
  code there for the platform's libraries too.
- **No allocator is shipped.** The application keeps the system's allocator and tunes it: on
  Linux glibc's `M_ARENA_MAX` and `malloc_trim`, on Windows the Segment Heap, selected in the
  application's manifest. mimalloc v3 in secure mode is the fallback should that prove
  insufficient. ASan builds always use the system allocator, which AddressSanitizer replaces.
- **Profile-guided optimisation** is not part of the platform. It happens at the application's
  final link: MSVC's PGO first, then AutoFDO or BOLT on Linux.

### Not done now, and why

- Per-library `-O3`, another allocator, profile-guided optimisation and BOLT: the application's
  final link decides these.
- Whole-program devirtualisation and virtual function elimination: they need one LTO unit split
  for the whole program, which stable Rust cannot join.
- `-fPIE` in place of `-fPIC` for the archives CMake builds, whose position-independent code
  setting gives `-fPIC`.

Never done: `-ffast-math`, `-march=native`, `--icf=all`, `/Qspectre`, and removing hardening.

## Static plugins without a package

KImageFormats' image format plugins, Sonnet's spelling back ends and fcitx5-qt's input method
plugin are installed as archives that no KDE package exports. The KDE layer adds a package for
them: `find_package(ZgandaPlatformPlugins)` defines `ZgandaPlatform::<name>` for each plugin built
for the system, such as `ZgandaPlatform::kimg_avif` or `ZgandaPlatform::sonnet_hunspell`, linking
what the plugin needs. Its `QT_PLUGIN_CLASS_NAME` property holds the class that
`Q_IMPORT_PLUGIN(<class>)` takes in the program, such as `QAVIFPlugin`. The package finds libheif, libjxl and
libraw through pkg-config, as KImageFormats does, so every consumer that loads it needs
pkg-config, on Windows too, even to link only a Sonnet back end.

## Linking a program

`smoke/` is a working example: a Rust program, built with cargo and CXX-Qt, that links every
layer of a variant the way zganda does. Its build script configures a CMake project,
`smoke/probe/`, and links what that project's `linkset` target links, read through CMake's file
API. Its build script leaves out the link fragments CMake gives the role `flags`: they hold the
compiler driver's flags, which rustc's link takes from `rustflags`, and also the link options
packages add to their consumers (`INTERFACE_LINK_OPTIONS`, such as a pkg-config module's
`LDFLAGS_OTHER`); a symbol missing from the link may need one of those. What a consumer's build
must give:

- the variant's flags from `share/zganda-platform/flags.json`, with `{prefix}`, `{build}` and
  `{sdk}` filled in: `rustflags` to rustc, `cflags`, `cxxflags` and `ldflags` to C and C++, and
  `env` to the environment (`CXXSTDLIB` empty on Linux, `MACOSX_DEPLOYMENT_TARGET` on macOS);
- rustc's linker: the toolchain's clang on Linux, MSVC's `link.exe` by its full path on Windows,
  since Git's shell puts its own `link` first on PATH; on macOS the system's `cc`, whose ld64 the
  flags point at the toolchain's libLTO;
- `CMAKE_PREFIX_PATH` set to the directory the layers are unpacked in, and `QT_HOST_PATH` to its
  `host` directory, where the host Qt's tools are;
- the CMake options `src/recipes/kde-consumer.ts` gives every project that finds the KDE
  packages: `msgfmt` and `msgmerge` for KF6I18n's macros, the base layer's static libintl on
  macOS and Windows, and on Windows its static zlib;
- pkg-config, for `ZgandaPlatformPlugins`;
- on Linux, every installed KDE package found before the first that needs it, as
  `cmake/find-installed.cmake` in this repository does: many KF6 package files do not find the
  packages their static link interfaces name.

The program sets `QT_QPA_PLATFORM=offscreen` for its checks, and on Windows
`QT_QPA_FONTDIR=C:/Windows/Fonts`, without which the offscreen platform draws text as boxes. Qt
is relocatable and finds its files beside the executable, so a program that reads files from the
layers (catalogues, QML modules on disk) is told where they are.

## The platform theme on Linux

Every Linux integration is linked in, and the program chooses among them at start, before it
creates its `QGuiApplication`, as `smoke/cpp/app.cpp` does and zganda does:

- When the user has set `QT_QPA_PLATFORMTHEME`, it is kept.
- When `XDG_CURRENT_DESKTOP` names `KDE`, nothing is set. Qt picks plasma-integration's theme by
  itself. That theme takes the colour scheme from `kdeglobals` and shows KIO's own file dialog in
  the process, as every KDE application on Plasma does. `PLASMA_INTEGRATION_USE_PORTAL` is not
  set.
- On every other desktop (GNOME, COSMIC, the tiling compositors, or none named), the program sets
  `QT_QPA_PLATFORMTHEME=xdgdesktopportal`.
  - Without it, Qt picks its GNOME theme on GNOME, which sends no file dialog to the portal, and
    elsewhere its generic theme, which follows neither the portal's colour scheme nor its file
    dialog.
  - The portal theme reads both from xdg-desktop-portal. It keeps the theme Qt would have picked,
    such as the GNOME theme, for palette, fonts and the rest.

The decoration needs no choice. qtwayland asks the compositor to draw it through `xdg-decoration`
where that is offered, and otherwise draws its own: `adwaita` on GNOME, `bradient` elsewhere.

The smoke test checks this headless on every Linux variant (`src/desktop.ts`). It runs under
weston, which offers no `xdg-decoration`, and sway, which does. Each runs in a private D-Bus
session with a mock portal (`smoke/desktop/mock_portal.py`), once for each of `KDE`, `GNOME`,
`COSMIC` and `sway`. Under `KDE` it leaves out the portal's colour scheme and file dialog, which
Plasma's own integration does not use.
