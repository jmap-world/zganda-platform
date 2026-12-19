# Consuming the platform

How an application gets a variant of the platform, checks it, and builds and links against it.
The smoke program in [`smoke/`](../smoke) does each step for every variant, and is the working
example this page points to. What zganda's build does is at the end.

## Variants

A variant is one platform built one way. Its id names the platform and the kind, and for a
release the CPU level: `<platform>-release-<level>`, `<platform>-debug` and `<platform>-asan`.
`VARIANTS` in [`src/platform.ts`](../src/platform.ts) is the list, and the plan builds exactly
those:

| Platform | Release | Debug | ASan+UBSan |
| --- | --- | --- | --- |
| `macos-arm64` | `macos-arm64-release-apple-m1` | `macos-arm64-debug` | |
| `linux-x64` | `linux-x64-release-x86-64-v2`, `linux-x64-release-x86-64-v3` | `linux-x64-debug` | `linux-x64-asan` |
| `linux-arm64` | `linux-arm64-release-armv8-a`, `linux-arm64-release-armv8.2-a` | `linux-arm64-debug` | `linux-arm64-asan` |
| `windows-x64` | `windows-x64-release-x86-64-v2`, `windows-x64-release-x86-64-v3` | `windows-x64-debug` | |
| `windows-arm64` | `windows-arm64-release-armv8.2-a` | `windows-arm64-debug` | |

Debug and ASan variants are built at the platform's baseline level, the lowest of its release
levels. Each kind has one purpose. The flags of every variant are written once, in
[`src/flags.ts`](../src/flags.ts) (MSVC's switches in
[`src/msvc-flags.ts`](../src/msvc-flags.ts)); `toolchain/toolchain.json` and
`share/zganda-platform/flags.json` in each prefix record them. This section says what each kind
is for and why its flags are what they are; the code holds the exact list.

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
  are optimised together at the application's final link. On Linux the application's Rust is
  optimised with them; on macOS it is not, since rustc's linker-plugin LTO passes options Apple's
  linker refuses (`docs/REGISTER.md`). On Windows `/O2 /GL`, linked with `/LTCG`.
- `NDEBUG`, so C's `assert` is compiled out, as in every upstream release build.
- Each function and global is put in a section of its own (`-ffunction-sections
  -fdata-sections`; `/Gy /Gw`), so that the final link drops what nothing uses and folds what is
  identical (`/OPT:REF,ICF`). On Linux the link folds identical code safely (`--icf=safe`),
  packs relative relocations (`-z pack-relative-relocs`) and merges strings that end another
  (`-O2`), and math functions do not set `errno` (`-fno-math-errno`), as on macOS by default.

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
  of C++ and Rust atomics compile to: `-march=armv8.2-a+rcpc` and `+rcpc` in Rust's features on
  Linux, `/arch:armv8.2+rcpc` on Windows. Every Armv8.2-A core of a Linux or Windows machine has
  it except these, which run the `armv8-a` variant: NVIDIA Jetson Xavier (Carmel), HiSilicon
  Kunpeng 920 (TSV110), Samsung Exynos M4 and Fujitsu A64FX. Every processor Windows 11 on Arm
  supports has RCpc.
- Linux `armv8.2-a` C and C++ is tuned for the Neoverse N1 (`-mtune=neoverse-n1`). macOS keeps
  the M1 as the oldest processor it runs on (`-mcpu=apple-m1`) and is tuned for the M5
  (`-mtune=apple-m5`). Tuning orders instructions for a processor; it uses none that the level
  lacks.
- Rust code is not tuned: rustc's only option for it, `-Ztune-cpu`, is unstable. Rust takes the
  level's processor and features alone.

### The QML compilers and the JIT

The host's Qt in `qt-tools-rest` ships `qmlcachegen`, which compiles the bindings and functions
it can type to C++, and `qmltc`, which compiles a QML type to a C++ class, on every platform: an
application can compile its QML ahead of time wherever Qt allows. It does so as the smoke program
does: its CMake probe declares the QML files in a static module (`qt_add_qml_module` with
`STATIC`, in [`smoke/probe/CMakeLists.txt`](../smoke/probe/CMakeLists.txt)), CMake runs the
host's `qmlcachegen` on them, and the program links the module's plugin target, whose compiled
units it then holds; the smoke check `qml-aot` finds them there.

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

## Getting a variant

### Tags and digests

Every variant is an OCI image index in `ghcr.io/jmap-world/zganda-platform`, whose manifests are
its layers, in build order. [`docs/OCI.md`](OCI.md) gives the media types, annotations and tags in
full. In short:

- `<variant>`, such as `linux-x64-release-x86-64-v3`, is the variant's current release. Each
  variant's tag moves alone, once that variant's layers are stored and signed, its smoke test
  passed, its SBOMs are valid and no cold rebuild holds one of its layers; no other variant is
  considered. Variants may therefore be at different versions at one time, even on one platform:
  a variant whose build fails keeps its last release while the others move on.
- `<variant>-<YYYYMMDD>-<run id>` names one release of the variant, by the day in UTC and the
  workflow run that made it, and never moves.
- A consumer pins the index's digest, `ghcr.io/jmap-world/zganda-platform@sha256:…`, and moves it
  on purpose. Nothing is ever deleted from the package, so every digest a consumer's history
  names stays fetchable.

The index is content-addressed: its digest fixes the digest of every layer's manifest, and so
the bytes of every archive. Its annotation `org.opencontainers.image.revision` names the commit
of this repository it was built from.

### Verifying the attestation

Before using an index, the consumer verifies its build provenance with the same command, and the
same flags, as the platform verifies its own layers (`verifyAttestation` in
[`src/oci-verify.ts`](../src/oci-verify.ts)):

```sh
gh attestation verify oci://ghcr.io/jmap-world/zganda-platform@<index digest> \
  --repo jmap-world/zganda-platform \
  --signer-workflow jmap-world/zganda-platform/.github/workflows/publish.yml \
  --source-ref refs/heads/main \
  --deny-self-hosted-runners
```

- `--signer-workflow` accepts only an attestation signed by `publish.yml`, the one workflow that
  pushes and attests layers and indexes. Other workflows call it, but a Sigstore certificate names
  the file that defines the signing job, so `publish.yml` is the signer of every release.
- `--source-ref refs/heads/main` refuses one made by `publish.yml` run from another branch:
  `--signer-workflow` alone matches any ref.
- `--deny-self-hosted-runners` refuses one made on a self-hosted runner, which the platform never
  uses.

Verifying the index covers its layers, whose digests it fixes. Each layer also carries its own
attestation, and the index its two SBOMs, CycloneDX and SPDX, each attested too; `docs/OCI.md`
gives the predicate types.

### Unpacking

Every layer's manifest holds one blob, its archive `<layer>-<key>.tar.gz`. The consumer pulls
each manifest the index lists (`oras pull ghcr.io/jmap-world/zganda-platform@<layer digest>`) and
unpacks every archive, in the index's order, into one directory: the prefix. The layers are
relocatable, so the prefix can be any directory. A path a library still holds from its build
names the build machine's prefix ([`src/build-paths.ts`](../src/build-paths.ts)); on Windows that
is `C:/Program Files/zganda-platform`, where only an administrator can create a directory, so no
other user of the machine can plant a plugin there. A library built with CMake (Qt, KDE and the
other CMake components) names it by that long name, and one of every other build by its 8.3 short
name, `C:/PROGRA~1/zganda-platform`, which names the same directory wherever `C:/Program Files`
has that short name.

### The prefix

Each archive's paths are relative to the prefix. After unpacking, the prefix holds:

- `toolchain/`: on macOS and Linux, LLVM's release (its programs and clang's resource directory),
  and on Linux libc++, libc++abi and libunwind built from the same release; on Windows only
  `llvm-readobj` and `llvm-nm`, since the compiler is MSVC, which cannot be redistributed. In
  every variant `toolchain/toolchain.json`, described below.
- `host/`: the Qt the build machine runs, with `moc`, `rcc`, `qmlcachegen`, `qmltc` and Qt's
  other tools, which CMake finds through `QT_HOST_PATH`.
- `bin/`, `include/` and `lib/`: the variant's programs (such as its `qmake`, a wrapper that runs
  the host's qmake with `bin/target_qt.conf`, which names the variant's Qt), headers and static
  libraries, with the CMake packages under `lib/cmake/` and the pkg-config files under
  `lib/pkgconfig/`.
- `plugins/`, `qml/`, `metatypes/` and `mkspecs/`: Qt's and KDE's plugins as static libraries,
  the QML modules, the type descriptions QML tooling reads, and qmake's module files.
- `share/zganda-platform/`: `flags.json`, the manifests of the fonts and the dictionaries, and
  the licence texts of the data files under `licenses/`.
- `share/fonts/noto/`: the Noto fonts, and on Linux `share/hunspell/`: the Hunspell
  dictionaries.
- The rest of what each package installs under `share/`, such as catalogues and icon data.

## What the prefix records

### `toolchain/toolchain.json`

Written by the toolchain layer (`toolchainRecord` and `systemRecord` in
[`src/layers/toolchain.ts`](../src/layers/toolchain.ts)):

- `variant`: the variant id.
- `llvm`: the LLVM release of the toolchain layer, such as `23.1.5`.
- `flags`: `cflags`, `cxxflags`, `ldflags` and `rustflags`, the variant's flags as the layers
  were built with them, with placeholders for the paths of the build machine.
- `placeholders`: each placeholder the flags use, with what it stands for.
- On Linux, `container`: the image the layers were built in, `ubuntu:24.04` by its digest, and
  `triple`: the target triple, whose directory under `toolchain/lib/` holds the C++ runtime.
- On macOS, `xcode`: the Xcode whose SDK the layers were built against.
- On Windows, `msvc_full_version`: the compiler's `_MSC_FULL_VER`, such as `195237032`;
  `msvc_toolset`: the toolset's directory name under `VC/Tools/MSVC`; `windows_sdk`: the
  Windows SDK the runner image provided; and `enter`: how to enter the same environment,
  `vcvarsall.bat <x64|arm64>`, with the variables that must be set afterwards
  (`VCToolsVersion` and `WindowsSDKVersion`), since vcvarsall reports success even when it
  set nothing.

### `share/zganda-platform/flags.json`

Written by the base layer (`writeFlags` in
[`src/layers/base-flags.ts`](../src/layers/base-flags.ts)) for consumers that compile code of their
own. It holds the variant's `Flags` of `src/flags.ts`, with its keys sorted:

- `cflags` and `cxxflags`: for C and C++; `cxxflags` holds every flag of `cflags` and the flags
  only C++ needs.
- `ldflags`: for a link the C or C++ compiler driver runs.
- `rustflags`: for rustc, whose link is the application's final link.
- `env`: the environment of the build. `CC`, `CXX`, `AR`, `NM` and `RANLIB` name the toolchain's
  programs under `{prefix}` on macOS and Linux, and MSVC's `cl` and `lib` by name on Windows,
  which vcvarsall puts on PATH. `SOURCE_DATE_EPOCH` is the time the layers write in place of the
  clock's. On macOS `MACOSX_DEPLOYMENT_TARGET`, `ZERO_AR_DATE` and `SDKROOT`; on Linux an empty
  `CXXSTDLIB`, which stops the cc crate from adding `-lstdc++`.

### The placeholders

Both files write the paths of the build machine as placeholders, which the consumer fills in
before use, as `fillPlaceholders` in [`src/smoke/build.ts`](../src/smoke/build.ts) does:

- `{prefix}`: the directory the layers are unpacked into. On macOS and Linux the C and C++ flags
  map it to `zganda-platform` in debug information and file names (`-ffile-prefix-map`), so that
  the `__FILE__` of a header under it, such as Qt's in `Q_ASSERT`, does not depend on where the
  layers are unpacked. Windows has no such map yet: CMake builds are given the prefix by its long
  name, which holds a space.
- `{build}`: the directory the consumer builds its sources in. The flags map it to `.` in debug
  information and file names (`-ffile-prefix-map`, `--remap-path-prefix`, `/pathmap`), so the
  outputs do not depend on where the source is checked out. Its map comes after the prefix's, so
  a build tree inside the prefix is still written as `.`.
- `{sdk}`: on macOS, the SDK the selected Xcode provides, as `xcrun --sdk macosx --show-sdk-path`
  prints it.

## Building against a variant

### The environment

A consumer's build sets these, each from the two files above and the prefix, never written out by
hand, so that a new platform version brings its own values:

| Variable | From |
| --- | --- |
| `CC`, `CXX`, `AR` | `flags.json`'s `env` |
| `CFLAGS`, `CXXFLAGS` | `flags.json`'s `cflags` and `cxxflags`, joined with spaces |
| `RUSTFLAGS` | `flags.json`'s `rustflags`, which carry what cross-language LTO needs (`-Clinker-plugin-lto` in a Linux release variant; on macOS rustc cannot drive it, as [`REGISTER.md`](REGISTER.md) records); cargo's `CARGO_ENCODED_RUSTFLAGS` keeps an argument that holds a space whole |
| `MACOSX_DEPLOYMENT_TARGET` | `flags.json`'s `env`, on macOS |
| `QMAKE` | `{prefix}/bin/qmake`, on Windows `{prefix}/bin/qmake.bat` (`qmakeOf` in [`src/smoke/probe.ts`](../src/smoke/probe.ts)): a wrapper that runs `host/`'s qmake for the variant's Qt, and needs no environment of its own |
| `PKG_CONFIG_PATH` | `{prefix}/lib/pkgconfig` and `{prefix}/share/pkgconfig`, for a build that runs pkg-config outside CMake, which finds them through `CMAKE_PREFIX_PATH` |

The rest of `flags.json`'s `env` goes into the environment too. `buildEnvOf` in
`src/smoke/build.ts` builds the smoke program's environment this way.

### rustc's LLVM

In a release variant on macOS and Linux the C and C++ libraries are LLVM bitcode, which the final
link optimises with the application's Rust. The linker reads the bitcode of both, and an older LLVM
cannot read a newer one's, so a rustc whose LLVM is newer than the toolchain's cannot link the
layers. Before building, a consumer compares the `LLVM version:` line of `rustc -vV` with
`toolchain.json`'s `llvm`, each part as a number, and stops, naming both, when rustc's is newer. An
older or equal LLVM is accepted. `checkLlvm` in [`src/checks/llvm.ts`](../src/checks/llvm.ts) is the
rule, and the smoke build runs it against its own rustc in every variant on macOS and Linux, so that
one rule holds for all. Windows does not need it, since MSVC, not LLVM, compiles its layers.

### MSVC's compiler on Windows

Release variants on Windows carry `/GL` objects, which link only with the compiler build that made
them. Before building, a consumer compares its compiler's `_MSC_FULL_VER` with `toolchain.json`'s
`msvc_full_version`, and stops, naming both, when they differ. `checkMsvc` in
[`src/checks/msvc.ts`](../src/checks/msvc.ts) is the rule, and the smoke build runs it against the
`cl` of its own MSVC environment in every Windows variant, as it runs `checkLlvm`. The compiler is
fixed by the Visual Studio Build Tools release that `[msvc]` of
[`pins/environment.toml`](../pins/environment.toml) pins, which every Windows job installs beside
the runner's own Visual Studio ([`.github/actions/msvc`](../.github/actions/msvc/action.yml)); a
consumer installs the same release, read from that file at the commit the index's
`org.opencontainers.image.revision` names. When Renovate moves `[msvc]`, each Windows platform's
next scheduled run rebuilds its layers with the new compiler, and the consumer's next platform
bump moves its own Build Tools release in the same change, which makes the two equal again. Debug
variants carry no `/GL`, but the check costs nothing and keeps one rule.

## Linking a program

`smoke/` is a working example: a Rust program, built with cargo and CXX-Qt, that links every
layer of a variant the way zganda does. Its build script configures a CMake project,
[`smoke/probe/`](../smoke/probe/CMakeLists.txt), and links what that project's `linkset` target
links, read through CMake's file API ([`smoke/fileapi/`](../smoke/fileapi)): the static Qt and
KDE libraries, the resources, and the `_init` objects whose static initialisers import Qt's
static plugins and QML modules. `linkset` itself is never built; rustc makes the program. The
build script leaves out the link fragments CMake gives the role `flags`: they hold the compiler
driver's flags, which rustc's link takes from `rustflags`, and also the link options packages add
to their consumers (`INTERFACE_LINK_OPTIONS`, such as a pkg-config module's `LDFLAGS_OTHER`); a
symbol missing from the link may need one of those. What a consumer's build must give:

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
- Qt found before ECM's find modules go on `CMAKE_MODULE_PATH`, as the probe does: Qt
  Multimedia's static FFmpeg plugin needs Qt's own `FindFFmpeg`, which defines the targets its
  link interface names (`FFmpeg::avformat` and the rest), and Qt appends its module directory
  after those already listed, so ECM's `FindFFmpeg`, which defines `FFmpeg::AVFORMAT` instead,
  would be taken and the configuration would fail to generate;
- pkg-config, for `ZgandaPlatformPlugins`;
- on Linux, every installed KDE package found before the first that needs it, as
  `cmake/find-installed.cmake` in this repository does: many KF6 package files do not find the
  packages their static link interfaces name.

### KDE's Qt plugins

Qt's own plugins and QML modules, and Kirigami's and the desktop style's, are imported by the
`_init` objects on the link line. KDE's Qt plugins are plain static libraries, so nothing on the
link line imports them: the program links each one's exported target and names its class with
`Q_IMPORT_PLUGIN`, as [`smoke/cpp/app.cpp`](../smoke/cpp/app.cpp) does:

| Plugin | CMake package and target | `Q_IMPORT_PLUGIN` | Platforms |
| --- | --- | --- | --- |
| Breeze's `QStyle` | `Breeze`, `Breeze::breeze6` | `StylePlugin` | all |
| Kirigami's platform plugin, from qqc2-desktop-style | `KF6QQC2DesktopStyle`, `KF6::org.kde.desktop` | `KirigamiPlasmaFactory` | all |
| KIconThemes' icon engine | `KF6IconThemes`, `KF6::KIconEnginePlugin` | `KIconEnginePlugin` | all |
| plasma-integration's platform theme | `PlasmaIntegration`, `KDE::KDEPlasmaPlatformTheme6` | `KdePlatformThemePlugin` | Linux |
| KWindowSystem's Wayland back end | `KF6WindowSystem`, `KF6::WindowSystemKWaylandPlugin` | `KWaylandPlugin` | Linux |

The plugins of `ZgandaPlatformPlugins`, below, are imported the same way, each by the class its
target names.

The program calls `KIconTheme::initTheme()` before it creates its `QApplication`. It registers
the Breeze icons compiled into KF6BreezeIcons as the fallback icon theme, and in a static build
the call is also what links KIconThemes' start-up code into the program.

### The C++ library on Linux

Rust links with `-nodefaultlibs`, so the compiler driver adds no C++ library to rustc's link.
`rustflags` name the toolchain's libc++ and libc++abi archives on the link line (`-l:libc++.a`,
`-l:libc++abi.a`), with `-stdlib=libc++` and lld; the program then needs only glibc at run time
for C++. The cc crate is kept from adding `-lstdc++` by the empty `CXXSTDLIB` of `flags.json`.

### The C runtime on Windows

Every variant is compiled `/MT` (`WINDOWS_CRT`, [`docs/SPIKES.md`](SPIKES.md)): every library links
the VC runtime statically, and the program takes the Universal CRT from the system. A consumer's
C and C++ take `/MT` from `cflags`, CMake projects take
`CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`, and Rust takes `-Ctarget-feature=+crt-static` from
`rustflags`. The final link swaps the static Universal CRT the `/MT` libraries ask for for the
shared one, with `/NODEFAULTLIB:libucrt.lib /DEFAULTLIB:ucrt.lib`, which `rustflags` and
`ldflags` carry (`UCRT_FROM_SYSTEM` in `src/msvc-flags.ts`). rustc's linker is MSVC's `link.exe`,
named by its full path beside the `cl` that vcvarsall put on PATH.

### Running the program

The smoke program sets `QT_QPA_PLATFORM=offscreen` for its checks, and on Windows
`QT_QPA_FONTDIR=C:/Windows/Fonts`, without which the offscreen platform draws text as boxes. Qt
is relocatable and finds its files beside the executable, so a program that reads files from the
layers (catalogues, QML modules on disk) is told where they are.

## Static plugins without a package

KImageFormats' image format plugins, Sonnet's spelling back ends and fcitx5-qt's input method
plugin are installed as archives that no KDE package exports. The KDE layer adds a package for
them: `find_package(ZgandaPlatformPlugins)` defines `ZgandaPlatform::<name>` for each plugin built
for the system, such as `ZgandaPlatform::kimg_avif` or `ZgandaPlatform::sonnet_hunspell`, linking
what the plugin needs. Its `QT_PLUGIN_CLASS_NAME` property holds the class that
`Q_IMPORT_PLUGIN(<class>)` takes in the program, such as `QAVIFPlugin`. The package finds
libheif, libjxl and libraw through pkg-config, as KImageFormats does, so every consumer that
loads it needs pkg-config, on Windows too, even to link only a Sonnet back end.

## Media

FFmpeg is built static and decode-only: no encoder, muxer, filter, device or network protocol.
Qt Multimedia's `QMediaFormat` reports a format or codec only when FFmpeg can also encode it, so
with this FFmpeg its decode lists are empty ([`docs/SPIKES.md`](SPIKES.md)). They say nothing of
what plays. The decoders, demuxers and parsers built are the ones FFmpeg's `enable.*` lists in
[`pins/media.toml`](../pins/media.toml) name. The media layer's record repeats them among
FFmpeg's configure options (`--enable-decoder=…` and the others), and each variant's SBOM gives
them as properties of FFmpeg (`enabled-decoder` and the others); an application that needs to know
what it can play keeps its own list from those.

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

The smoke test checks this headless on every Linux variant (`src/smoke/desktop.ts`). It runs under
weston, which offers no `xdg-decoration`, and sway, which does. Each runs in a private D-Bus
session with a mock portal (`smoke/desktop/mock_portal.py`), once for each of `KDE`, `GNOME`,
`COSMIC` and `sway`. Under `KDE` it leaves out the portal's colour scheme and file dialog, which
Plasma's own integration does not use.

## Run time on Linux

A Linux program linked against a variant needs these shared libraries of the system at run time,
as `smoke/expect/needs-linux-x64.txt` and `needs-linux-arm64.txt` list them and the smoke test
checks:

- glibc (`libc.so.6`, `libm.so.6`, `libresolv.so.2` and the dynamic loader);
- EGL and GL (`libEGL.so.1`, `libGL.so.1`), through libglvnd;
- libwayland (`libwayland-client.so.0`, `libwayland-cursor.so.0`, `libwayland-egl.so.1`);
- GLib (`libglib-2.0`, `libgobject-2.0`, `libgio-2.0`, `libgthread-2.0`);
- libmount and libblkid;
- libva, libva-drm and libdrm;
- libpulse.

Qt loads two more only when they are present: OpenSSL, for its TLS classes, which KIO uses, and
PipeWire, which Qt Multimedia uses. A distribution package names the packages of all of these;
[`docs/DEPENDENCIES.md`](DEPENDENCIES.md), "Shared, and why", gives Ubuntu's names of the
libraries the platform chose to leave shared, and why. macOS and Windows programs need only the
system's own libraries.

## zganda's build

zganda is the platform's consumer, and its build uses the platform as this page describes:

- **The pin.** One file in zganda names, for each variant zganda builds, the index's digest,
  `ghcr.io/jmap-world/zganda-platform:<variant>@sha256:<digest>`. zganda's Renovate moves the
  digest through its `docker` datasource, which reads the tag's current digest from GHCR; the
  tag is no version, so only the digest moves.
- **`just platform`** pulls the variant a build needs, verifies the index with the
  `gh attestation verify` command above, with every one of its four flags, and unpacks the layers
  under `build/`. A development build defaults to the platform's debug variant; a release build
  takes a release level.
- **Before building,** it runs the rustc LLVM check on macOS and Linux and the `_MSC_FULL_VER`
  check on Windows, both described above, each stopping with both versions named.
- **On Windows** zganda installs the Visual Studio Build Tools release of `[msvc]`, as this
  repository's `.github/actions/msvc` does, and enters it with `vcvarsall.bat <x64|arm64>`,
  refusing unless `VCToolsVersion` and `WindowsSDKVersion` are set. A platform bump that moves
  `msvc_full_version` moves zganda's Build Tools release in the same pull request.
- **Building and linking** follow "Building against a variant" and "Linking a program": CXX-Qt's
  qmake lookup and the C compiler pointed at the prefix, the CMake probe read through the file
  API, `Q_IMPORT_PLUGIN` for KDE's Qt plugins, `KIconTheme::initTheme()`, libc++ on the Rust link
  line on Linux, and `WINDOWS_CRT` with `link.exe` by full path on Windows.
- **The Linux platform theme** is chosen at start as "The platform theme on Linux" says.
- **The consumer guidance** of "Guidance for the application" applies: no per-library `-O3`, the
  system allocator tuned, and profile-guided optimisation at zganda's final link.
- **Linux builds** of zganda's gate and releases run in the container `toolchain.json`'s
  `container` names, so that what zganda links matches what the platform was built against and
  the glibc floor holds.
- **The register.** The entries of [`docs/REGISTER.md`](REGISTER.md) that a program inherits are
  entries of zganda's register too.
