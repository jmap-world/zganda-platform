# Consuming the platform

How an application gets a variant of the platform, checks it, and builds and links against it.
The smoke program in [`smoke/`](../smoke) does each step for every variant, and is the working
example this page points to. What zganda's build does is at the end.

## Variants

A variant is one platform built one way. Its id names the platform and the kind, and for a
release the CPU level: `<platform>-release-<level>` and `<platform>-debug`.
`VARIANTS` in [`src/platform.ts`](../src/platform.ts) is the list, and the plan builds exactly
those:

| Platform | Release | Debug |
| --- | --- | --- |
| `macos-arm64` | `macos-arm64-release-apple-m1` | `macos-arm64-debug` |
| `windows-x64` | `windows-x64-release-x86-64-v2`, `windows-x64-release-x86-64-v3` | `windows-x64-debug` |
| `windows-arm64` | `windows-arm64-release-armv8.2-a` | `windows-arm64-debug` |

Debug variants are built at the platform's baseline level, the lowest of its release levels.
Each kind has one purpose. The flags of every variant are written once, in
[`src/flags.ts`](../src/flags.ts) (MSVC's switches in
[`src/msvc-flags.ts`](../src/msvc-flags.ts)); `share/zganda-platform/flags.json` in each prefix
records them. This section says what each kind is for and why its flags are what they are; the
code holds the exact list.

### Debug: daily development

- Lightly optimised (`-Og`; `/O1` with MSVC) with full debug information, so that a debugger
  shows the program as written and the program is still fast enough to use all day.
- Qt's and KDE's assertions are on (`QT_FORCE_ASSERTS`), and so is C's `assert`.
- Frame pointers are kept in every function, leaf functions too, in C, C++ and Rust
  (`-fno-omit-frame-pointer -mno-omit-leaf-frame-pointer`, `-Cforce-frame-pointers=yes`), so
  that Instruments and other sampling profilers walk the stack without reading debug
  information.
- libc++ checks in its extensive hardening mode. On Windows the build takes MSVC's library
  hardening (`_MSVC_STL_HARDENING`) and the release C runtime (`/MT`); MSVC's debug iterators
  (`_ITERATOR_DEBUG_LEVEL=2`) would need the debug runtime, `/MTd`, and are not used.
- The standard hardening of every variant, `_FORTIFY_SOURCE` included.

### Release: shipping, performance first

- On macOS `-O2` with ThinLTO: the C and C++ libraries ship as bitcode archives, and are
  optimised together at the application's final link. The application's Rust is not optimised
  with them, since rustc's linker-plugin LTO passes options Apple's linker refuses
  (`docs/REGISTER.md`). On Windows `/O2 /GL`, linked with `/LTCG`, but for FFmpeg, which takes no
  `/GL` (`docs/REGISTER.md`); a consumer's own C and C++ take no `/GL` either (below).
- `NDEBUG`, so C's `assert` is compiled out, as in every upstream release build.
- Each function and global is put in a section of its own (`-ffunction-sections
  -fdata-sections`; `/Gy /Gw`), so that the final link drops what nothing uses and folds what is
  identical (`/OPT:REF,ICF`).

The release rule:

> Release keeps only the hardening that costs about 1% or less AND that Chrome, Firefox and Apple
> ship in their release builds. Release keeps no hardening beyond that. That is: stack protector
> strong, `_FORTIFY_SOURCE`, the CET, BTI and PAC marks, CFG, PIE, libc++'s fast hardening mode and
> MSVC's STL hardening. Release takes no `-ftrivial-auto-var-init`, no Spectre mitigations, no
> sanitizers and no assertions. The rule is applied from what those projects are known to ship;
> no flag is measured.

### CPU levels

- `x86-64-v2` and `x86-64-v3` are the architecture levels of those names.
- `armv8.2-a` adds RCpc (`FEAT_LRCPC`), whose load-acquire instruction (`LDAPR`) acquire loads
  of C++ and Rust atomics compile to: `/arch:armv8.2+rcpc` in MSVC and `+rcpc` in Rust's
  features. Every processor Windows 11 on Arm supports has RCpc.
- macOS keeps the M1 as the oldest processor it runs on (`-mcpu=apple-m1`) and is tuned for the
  M5 (`-mtune=apple-m5`). Tuning orders instructions for a processor; it uses none that the level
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

CXX-Qt compiles the QML files of its modules with the same `qmlcachegen`, but gives it no import
path. The tool then looks for the modules a file imports where the `qt.conf` beside it says: in the
prefix's `qml/`. `qml-aot` checks a file built this way too, `smoke/qml/Typed.qml`. Only modules in
that directory are found this way.

The QML JIT stays at Qt's default. Qt builds it on Windows x64. On macOS arm64 and Windows arm64
Qt has no JIT, and what is not compiled ahead of time runs in the
interpreter.

### Guidance for the application

- **No per-library `-O3`.** Under ThinLTO the final link's optimisation level decides the code
  generated for the bitcode, so an application that links with rustc at `opt-level = 3` gets O3
  code there for the platform's libraries too.
- **No allocator is shipped.** The application keeps the system's allocator and tunes it: on
  Windows the Segment Heap, selected in the application's manifest. mimalloc v3 in secure mode is
  the fallback should that prove insufficient.
- **Profile-guided optimisation** is not part of the platform. It happens at the application's
  final link: MSVC's PGO on Windows.

### Not done now, and why

- Per-library `-O3`, another allocator and profile-guided optimisation: the application's final
  link decides these.
- Whole-program devirtualisation and virtual function elimination: they need one LTO unit split
  for the whole program, which stable Rust cannot join.
- `-fPIE` in place of `-fPIC` for the archives CMake builds, whose position-independent code
  setting gives `-fPIC`.

Never done: `-ffast-math`, `-march=native`, `/Qspectre`, and removing hardening.

## Getting a variant

### Tags and digests

Every variant is an OCI image index in `ghcr.io/jmap-world/zganda-platform`, whose manifests are
its layers, in build order. [`docs/OCI.md`](OCI.md) gives the media types, annotations and tags in
full. In short:

- `<variant>`, such as `windows-x64-release-x86-64-v3`, is the variant's current release. Each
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

- `toolchain/`: on macOS, LLVM's release (its programs and clang's resource directory); on
  Windows only `llvm-readobj` and `llvm-nm`, since the compiler is MSVC, which cannot be
  redistributed. In every variant `toolchain/toolchain.json`, described below.
- `host/`: the Qt the build machine runs, with `moc`, `rcc`, `qmlcachegen`, `qmltc` and Qt's
  other tools, which CMake finds through `QT_HOST_PATH`.
- `bin/`, `include/` and `lib/`: the variant's programs (such as its `qmake`: on macOS a wrapper
  that runs the host's qmake with `bin/target_qt.conf`, which names the variant's Qt; on Windows
  `qmake.exe`, a copy of the host's qmake, beside `bin/qt.conf`, which names it), headers and static
  libraries, with the CMake packages under `lib/cmake/` and the pkg-config files under
  `lib/pkgconfig/`.
- `plugins/`, `qml/`, `metatypes/` and `mkspecs/`: Qt's and KDE's plugins as static libraries,
  the QML modules, the type descriptions QML tooling reads, and qmake's module files.
- `share/zganda-platform/`: `flags.json`, the manifest of the fonts, and the licence texts of the
  data files under `licenses/`.
- `share/fonts/noto/`: the Noto fonts.
- The rest of what each package installs under `share/`, such as catalogues and icon data.

## What the prefix records

### `toolchain/toolchain.json`

Written by the toolchain layer (`toolchainRecord` and `systemRecord` in
[`src/layers/toolchain.ts`](../src/layers/toolchain.ts)). One toolchain layer serves every variant
of a platform, so the file says nothing of the variant a prefix holds, whose flags are in
`flags.json`, below. It holds:

- `llvm`: the LLVM release of the toolchain layer, such as `23.1.5`.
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
own. It holds the `Flags` that `consumerFlagsFor` of `src/flags.ts` gives, with its keys sorted: the
variant's own, but that on Windows `cflags` and `cxxflags` of release variants leave out `/GL`, and
`ldflags` of debug variants leave out `/INCREMENTAL:NO`
([Linking a program](#linking-a-program) says why):

- `cflags` and `cxxflags`: for C and C++; `cxxflags` holds every flag of `cflags` and the flags
  only C++ needs.
- `ldflags`: for a link the C or C++ compiler driver runs.
- `rustflags`: for rustc, whose link is the application's final link.
- `env`: the environment of the build. `CC`, `CXX`, `AR`, `NM` and `RANLIB` name the toolchain's
  programs under `{prefix}` on macOS, and MSVC's `cl` and `lib` by name on Windows,
  which vcvarsall puts on PATH. `SOURCE_DATE_EPOCH` is the time the layers write in place of the
  clock's. On macOS also `MACOSX_DEPLOYMENT_TARGET`, `ZERO_AR_DATE` and `SDKROOT`.

### The placeholders

`flags.json` writes the paths of the build machine as placeholders, which the consumer fills in
before use, as `fillPlaceholders` in [`src/smoke/build.ts`](../src/smoke/build.ts) does:

- `{prefix}`: the directory the layers are unpacked into. On macOS the C and C++ flags map it to
  `zganda-platform` in debug information and file names (`-ffile-prefix-map`), so that the
  `__FILE__` of a header under it, such as Qt's in `Q_ASSERT`, does not depend on where the layers
  are unpacked. The Windows flags have no such map: CMake builds are given the prefix by its long
  name, which holds a space, and a list of flags reaches a build as one string split at spaces.
  The layers' own CMake builds of a Windows debug variant add the map, quoted, to their Debug
  flags.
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
| `RUSTFLAGS` | `flags.json`'s `rustflags`; cargo's `CARGO_ENCODED_RUSTFLAGS` keeps an argument that holds a space whole |
| `MACOSX_DEPLOYMENT_TARGET` | `flags.json`'s `env`, on macOS |
| `QMAKE` | `{prefix}/bin/qmake`, on Windows `{prefix}\bin\qmake.exe` (`qmakeOf` in [`src/smoke/probe.ts`](../src/smoke/probe.ts)): qmake for the variant's Qt, which needs no environment of its own, since CXX-Qt runs it with none. On macOS it is a shell wrapper that runs `host/`'s qmake; on Windows a copy of that qmake that reads `bin\qt.conf` before the `qt.conf` it embeds (qtbase's patch 0004). A batch wrapper would not do on Windows: on Windows on Arm cmd.exe runs no batch file when `SystemRoot` is not set. |
| `PKG_CONFIG_PATH` | `{prefix}/lib/pkgconfig` and `{prefix}/share/pkgconfig`, for a build that runs pkg-config outside CMake, which finds them through `CMAKE_PREFIX_PATH` |

The rest of `flags.json`'s `env` goes into the environment too. `buildEnvOf` in
`src/smoke/build.ts` builds the smoke program's environment this way.

### rustc's LLVM

In a release variant on macOS the C and C++ libraries are LLVM bitcode, which the final link
optimises. An older LLVM cannot read the bitcode of a newer one, so a rustc whose LLVM is newer than
the toolchain's cannot link the layers. Before building, a consumer compares the `LLVM version:`
line of `rustc -vV` with `toolchain.json`'s `llvm`, each part as a number, and stops, naming both,
when rustc's is newer. An older or equal LLVM is accepted. `checkLlvm` in
[`src/checks/llvm.ts`](../src/checks/llvm.ts) is the rule, and the smoke build runs it against its
own rustc in every variant on macOS. Windows does not need it, since MSVC, not LLVM, compiles its
layers. The platform's own Rust, in `mise.toml`, is held to the same rule before it moves: a test
compares its LLVM with the one `pins/toolchain.toml` pins. A Rust release can bring an LLVM that no
platform version has yet, and a consumer then keeps its older rustc until one does.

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
  `env` to the environment (`MACOSX_DEPLOYMENT_TARGET` on macOS). The file holds the variant's
  own flags but for two on Windows (`consumerFlagsFor` in [`src/flags.ts`](../src/flags.ts)). In
  debug its `ldflags` leave out `/INCREMENTAL:NO`, which makes the layers' own programs the same
  from build to build but would make each of a consumer's links a full one. In release its `cflags`
  and `cxxflags` leave out `/GL`. Cargo's build scripts, CXX-Qt's and
  cxx's among them, compile C and C++ with the cc crate into archives that rustc copies into each
  crate's rlib, and rustc writes the rlib's symbol index without the symbols of `/GL` objects,
  which it cannot read ([rust-lang/rust#26003](https://github.com/rust-lang/rust/issues/26003)),
  so `link.exe` finds none of their definitions. The link still names `/LTCG`, for the layers'
  own `/GL` objects;
- rustc's linker: on macOS the system's `cc`, whose ld64 the flags point at the toolchain's
  libLTO, and on Windows MSVC's `link.exe` by its full path, since Git's shell puts its own
  `link` first on PATH;
- `CMAKE_PREFIX_PATH` set to the directory the layers are unpacked in, and `QT_HOST_PATH` to its
  `host` directory, where the host Qt's tools are;
- the CMake options `src/recipes/kde-consumer.ts` gives every project that finds the KDE
  packages: `msgfmt` and `msgmerge` for KF6I18n's macros, the base layer's static libintl on
  macOS and Windows, and on Windows its static zlib. On macOS the two programs are in the prefix's
  `bin/`, with `xgettext`, `msgen` and `msgfilter`, which make a template and a catalogue from
  source files. They are built without iconv, so they read and write UTF-8 and ASCII catalogues
  alone; `msgen` marks a catalogue that holds only ASCII as `charset=ASCII`, to be changed to UTF-8
  before other letters go in. `msgen` aborts on a template that names a source file with a space in
  its path, or standard input. The Windows variants ship none of them, and the consumer names its
  own, such as MSYS2's;
- Qt found before ECM's find modules go on `CMAKE_MODULE_PATH`, as the probe does: Qt
  Multimedia's static FFmpeg plugin needs Qt's own `FindFFmpeg`, which defines the targets its
  link interface names (`FFmpeg::avformat` and the rest), and Qt appends its module directory
  after those already listed, so ECM's `FindFFmpeg`, which defines `FFmpeg::AVFORMAT` instead,
  would be taken and the configuration would fail to generate;
- `find_package(KF6Kirigami)` and `find_package(KF6Sonnet)` beside
  `find_package(KF6QQC2DesktopStyle)`: the desktop style's QML imports `org.kde.kirigami` and
  `org.kde.sonnet`, but its CMake package finds neither package, and these define the plugin
  targets of the two modules;
- `find_package(KF6ItemModels)` beside `find_package(KF6KirigamiAddons)`, for the same reason: the
  QML of Kirigami Addons' `delegates`, `treeview` and `statefulapp` imports `org.kde.kitemmodels`,
  and that of `formcard` and others imports `delegates`. Without it CMake warns that the plugin is
  not linked and goes on, and the types that need it, such as `ShortcutsEditor`, do not load;
- `find_package(KF6KirigamiAppComponents)` for `org.kde.kirigami.actioncollection` and
  `org.kde.kirigami.settings`, with the packages of the modules their QML imports: KF6ItemModels,
  KF6Kirigami, KF6CoreAddons and KF6Sonnet;
- on macOS, `-lc++` for a program that uses no crate with C++ in it, such as a second binary of a
  package, since the build script's link arguments go to every binary. The link line CMake gives
  leaves out the C++ library, which a C++ compiler driver adds by itself and rustc, which links
  with `cc`, does not. For a program that uses a crate whose C++ the cc crate compiled, as the
  smoke program does, rustc names it already;
- pkg-config, which the prefix does not hold, for KF6Archive's package, which finds zstd with it,
  and so for every package that finds KF6Archive's, such as KF6IconThemes; and for
  `ZgandaPlatformPlugins`.

### KDE's Qt plugins

Qt's own plugins and QML modules, and Kirigami's and the desktop style's, are imported by the
`_init` objects on the link line. KDE's Qt plugins are plain static libraries, so nothing on the
link line imports them: the program links each one's exported target and names its class with
`Q_IMPORT_PLUGIN`, as [`smoke/cpp/app.cpp`](../smoke/cpp/app.cpp) does:

| Plugin | CMake package and target | `Q_IMPORT_PLUGIN` |
| --- | --- | --- |
| Breeze's `QStyle` | `Breeze`, `Breeze::breeze6` | `StylePlugin` |
| Kirigami's platform plugin, from qqc2-desktop-style | `KF6QQC2DesktopStyle`, `KF6::org.kde.desktop` | `KirigamiPlasmaFactory` |
| KIconThemes' icon engine | `KF6IconThemes`, `KF6::KIconEnginePlugin` | `KIconEnginePlugin` |

The plugins of `ZgandaPlatformPlugins`, below, are imported the same way, each by the class its
target names.

The program calls `KIconTheme::initTheme()` before it creates its `QApplication`. It registers
the Breeze icons compiled into KF6BreezeIcons as the fallback icon theme, and in a static build
the call is also what links KIconThemes' start-up code into the program.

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

A program linked against a variant needs only the system's own libraries at run time: the smoke test
checks the libraries the binary names (`src/smoke/needs.ts`). The smoke program sets
`QT_QPA_PLATFORM=offscreen` for its checks, and on Windows `QT_QPA_FONTDIR=C:/Windows/Fonts`,
without which the offscreen platform draws text as boxes. Qt is relocatable and finds its files
beside the executable, so a program that reads files from the layers (catalogues, QML modules on
disk) is told where they are.

On Windows the KDE libraries look for their data through `QStandardPaths`, which searches, after the
user's and the machine's data directories, the program's directory and `data/` within it. A program
therefore ships KDE's catalogues by copying the prefix's `share/locale/` to `data/locale/` beside
its executable, and anything else it uses of KDE's data in `share/`, such as `color-schemes/`, to
`data/` in the same way. `KLocalizedString::addDomainLocaleDir()`, which the smoke program calls,
names another directory for one KI18n catalogue (`.mo`), but not for KI18n's scripting files
(`LC_SCRIPTS/ki18n6/*.js`), which only `QStandardPaths` finds and which the copy of `share/locale/`
includes; the KDE libraries that use Qt's catalogues (`.qm`) have no such call.

On macOS they search the user's and the machine's `Application Support/<program>` and then the
bundle's `Contents/Resources`, or the program's directory where there is no bundle. The KDE
libraries' catalogues, `.qm` and `.mo`, go to `Contents/Resources/locale/<language>/LC_MESSAGES/`.
KI18n's scripting files are the exception: it looks for them in the user's and the machine's
`Application Support/` alone, never in the bundle.

When the program starts, KI18n loads Qt's own catalogues, `qtbase_<language>.qm` and
`qtmultimedia_<language>.qm`, and the KDE libraries load theirs. Both take the system's languages
unless `LANGUAGE` is set; KI18n then tries every language it lists, and the KDE libraries the first
alone. Qt takes the direction of the layout from `qtbase`'s catalogue: without it a program in
Arabic, Hebrew or Persian is laid out from left to right.

A program ships these catalogues from the prefix's `translations/`, and needs no `qt.conf` for them:
Qt looks in `Contents/Resources/translations/` of a macOS bundle, and otherwise in `translations/`
beside the executable. A `qt.conf` that sets `Translations` names another directory.

The loaders reach the program through items of the link line that ask for their symbols,
`-Wl,-u,_ecm_qm_loader_<catalogue>` on macOS and `-INCLUDE:ecm_qm_loader_<catalogue>` on Windows. A
build that reads the link line itself must pass them on. The smoke program ships its catalogues in
[`smoke/src/catalogues.rs`](../smoke/src/catalogues.rs).

## Static plugins without a package

KImageFormats' image format plugins and Sonnet's spelling back ends are installed as archives that
no KDE package exports. The KDE layer adds a package for them: `find_package(ZgandaPlatformPlugins)`
defines `ZgandaPlatform::<name>` for each plugin built for the system, such as
`ZgandaPlatform::kimg_avif` or `ZgandaPlatform::sonnet_nsspellchecker`, linking what the plugin
needs. Its `QT_PLUGIN_CLASS_NAME` property holds the class that `Q_IMPORT_PLUGIN(<class>)` takes in
the program, such as `QAVIFPlugin`. The package finds libheif, libjxl and libraw through pkg-config,
as KImageFormats does, so every consumer that loads it needs pkg-config, on Windows too, even to
link only a Sonnet back end.

## Media

FFmpeg is built static and decode-only: no encoder, muxer, filter, device or network protocol.
Qt Multimedia's `QMediaFormat` reports a format or codec only when FFmpeg can also encode it, so
with this FFmpeg its decode lists are empty ([`docs/SPIKES.md`](SPIKES.md)). They say nothing of
what plays. The decoders, demuxers and parsers built are the ones FFmpeg's `enable.*` lists in
[`pins/media.toml`](../pins/media.toml) name. The media layer's record repeats them among
FFmpeg's configure options (`--enable-decoder=…` and the others), and each variant's SBOM gives
them as properties of FFmpeg (`enabled-decoder` and the others); an application that needs to know
what it can play keeps its own list from those.

## zganda's build

When CXX-Qt cannot use `QMAKE`, its build scripts report only "Could not find Qt", with neither
qmake's exit code nor its output. Before its build, the smoke runs
[`smoke/qmake-check/`](../smoke/qmake-check), which asks `QMAKE` for `QT_VERSION` as CXX-Qt
does, with an empty environment, asks `host/`'s qmake too, given the file that names the
variant's Qt, and prints every answer. A
consumer that wants a clear failure in place of CXX-Qt's can run the same check first.

zganda is the platform's consumer, and its build uses the platform as this page describes:

- **The pin.** One file in zganda names, for each variant zganda builds, the index's digest,
  `ghcr.io/jmap-world/zganda-platform:<variant>@sha256:<digest>`. zganda's Renovate moves the
  digest through its `docker` datasource, which reads the tag's current digest from GHCR; the
  tag is no version, so only the digest moves.
- **`just platform`** pulls the variant a build needs, verifies the index with the
  `gh attestation verify` command above, with every one of its four flags, and unpacks the layers
  under `build/`. A development build defaults to the platform's debug variant; a release build
  takes a release level.
- **Before building,** it runs the rustc LLVM check on macOS and the `_MSC_FULL_VER`
  check on Windows, both described above, each stopping with both versions named.
- **On Windows** zganda installs the Visual Studio Build Tools release of `[msvc]`, as this
  repository's `.github/actions/msvc` does, and enters it with `vcvarsall.bat <x64|arm64>`,
  refusing unless `VCToolsVersion` and `WindowsSDKVersion` are set. A platform bump that moves
  `msvc_full_version` moves zganda's Build Tools release in the same pull request.
- **Building and linking** follow "Building against a variant" and "Linking a program": CXX-Qt's
  qmake lookup and the C compiler pointed at the prefix, the CMake probe read through the file
  API, `Q_IMPORT_PLUGIN` for KDE's Qt plugins, `KIconTheme::initTheme()`, and `WINDOWS_CRT` with
  `link.exe` by full path on Windows.
- **The consumer guidance** of "Guidance for the application" applies: no per-library `-O3`, the
  system allocator tuned, and profile-guided optimisation at zganda's final link.
- **The register.** The entries of [`docs/REGISTER.md`](REGISTER.md) that a program inherits are
  entries of zganda's register too.
