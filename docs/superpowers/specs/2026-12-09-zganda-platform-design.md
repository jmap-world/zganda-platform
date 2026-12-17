# zganda-platform: every native dependency, built from source, published daily

Design, 2026-12-09. Written from a brainstorming session with the developer; every decision in §5
is the developer's unless marked *(builder's call)*.

## 1. Intent

zganda's native dependencies arrive today by five routes:

- **Qt** comes from Homebrew on the developer's Mac and from Qt's prebuilt binaries (aqtinstall)
  in CI and in the Linux machine.
- **The 31 KDE libraries** are built from pinned tarballs by `tools/kde.ts` on every machine, and
  cached in CI.
- **System libraries** come from apt (`kde/linux-packages.txt`) and Homebrew (gettext, llvm).
- **Compilers** are Homebrew's clang on macOS and the runner's GCC on Linux.
- **Rust** comes from mise.

The result is scattered and not tuned for what an email client uses. Qt's prebuilt Linux binaries
carry X11 and xcb, which zganda, being Wayland only, never wants (`docs/REGISTER.md`). Nothing in
the chain gives a complete bill of materials.

**zganda-platform** replaces all of this. Every native dependency is built from source by GitHub
Actions, natively on each operating system and processor, at pinned versions that Renovate moves.
Each component is configured for what zganda needs and nothing more. Each build is published as a
signed, content-addressed set of layers with an SBOM that meets CISA's *2026 Minimum Elements for
a Software Bill of Materials*. zganda then stops dealing with native dependencies: it names a
platform build by digest and links it.

## 2. Goals, non-goals, anti-goals

**Goals**

- Every native library, every Qt and KDE module, and every data file zganda needs is built (or,
  for data, fetched) by the platform's own workflows from pinned, checksummed sources. The runner
  supplies only the operating system and its SDK; on Windows each job installs MSVC from a pinned
  Build Tools release.
- Five platforms, each built natively on its own GitHub-hosted runner: macOS arm64, Linux x64,
  Linux arm64, Windows x64, Windows arm64.
- As much as possible is linked statically; whatever cannot be is listed, with the reason.
- Release builds are fast: tuned per CPU level, link-time optimised across Rust and C++ where the
  toolchain allows, and hardened.
- Builds are reproducible: a cold rebuild gives the same bytes, and this is checked every week.
- Every published build carries a signed SBOM in CycloneDX 1.7 and SPDX 3.0, and signed build
  provenance.
- zganda builds against exactly one platform build per commit, named by digest.

**Non-goals**

- Packaging zganda for users. That is stage 67's work. The platform is a *build input*; users
  never see it.
- Building the compilers or Rust from source.
- Profile-guided optimisation and BOLT in the first version (§10).

**Anti-goals** (failure even if everything builds)

- A build that silently reuses a stale or unverified layer.
- A zganda commit whose platform can no longer be fetched.
- A component's version written in two places (P6).
- Work on this colliding with the umbrella's stage work in the zganda repository.

## 3. Constraints

- **GitHub-hosted runners, public repository** (free standard runners, read 2026-12-09):
  - Linux and Windows, x64 and arm64: 4 CPUs, 16 GB of RAM.
  - macOS arm64: 3 M1 cores, 7 GB of RAM.
  - GitHub documents 14 GB of disk, but the runners measured (`docs/SPIKES.md`) had far more
    free: 86–106 GB on Linux, 95 GB on macOS, 124 GB on `C:` and 220 GB on `D:` on Windows arm64.
    Windows x64 has only 27–30 GB free on `C:` and 147 GB on `D:`.
  - A job may run for at most **6 hours**.
  - At most 20 jobs run at once, and at most **5 on macOS**. macOS runners are scarce, and jobs on
    them can be abandoned for lack of a runner.
- **The CPUs behind the runners**, from runners' own reports in public logs, since GitHub names
  only the M1:
  - Linux x64 lands on a mix of AMD EPYC 7763, EPYC 9V74/9V45, Xeon 8370C, Xeon 8573C and
    Xeon 6975P-C.
  - Windows x64 reports EPYC 7763.
  - The arm64 runners have been Azure Cobalt 100 (Neoverse N2, Armv9.0-A) and Neoverse V3.
  - Every CPU level chosen in §5 runs on its runner.
- **Toolkit support:**
  - Qt 6.12 supports MSVC (2022, 2026) and MinGW on Windows, and MSVC only on Windows on ARM.
  - It supports macOS 14.4 and later, built with Xcode 16 or newer.
  - Qt 6.12 is the last Qt to support Windows 10.
- **Cross-language LTO:** pinned Rust 1.100.1 is built on LLVM 23.1.5. The rustc book requires a
  linker plugin at least as new as the newest compiler involved. The runners' own Clang (22.1.2
  on Ubuntu 26.04) and Xcode's clang are too old to optimise across into Rust.
- **Windows C runtime:** Rust always links MSVC's release C runtime, so every Windows variant,
  Debug included, uses it. MSVC's `/GL` objects link only with the exact toolset that compiled
  them.
- **MSVC is pinned through a Visual Studio release.** A versioned component (`VC.14.52.x86.x64`)
  names only a minor line, and its build is whatever the installing release carries. A
  fixed-version Build Tools bootstrapper installs from its own release's manifest, which holds
  one build of each MSVC package, so the release pins the compiler exactly. The runner images
  roll out Visual Studio updates over weeks, so two jobs of one run can otherwise get different
  compilers (19.52.37029 and 19.52.37032 were both seen). A serviced compiler keeps the toolset
  directory of the first build of its line: the 19.52.37032 compiler installs into `14.52.37025`,
  so `VCToolsVersion` does not tell builds apart and `cl`'s version does.
- **Disallowed by the umbrella's rules:**
  - No dependency is adopted without the developer's approval (rule 3).
  - Nothing private is logged (rule 10).
  - Every pin moves by Renovate.
  - Code comments stand alone (see `CLAUDE.md`).
  - No emulation of a processor.

## 4. Approaches considered

**How the components are built.**

- **Our own driver over one pin table — chosen.** This is the route `tools/kde.ts` already takes
  for 31 libraries, grown to every component: Bun scripts read a TOML pin table, fetch each source,
  check it and build it. Each pin moves on upstream's release day, the configuration is fully
  ours, and the SBOM is written straight from the pins. Where vcpkg has already solved a static
  or MSVC problem, its patch file is copied in with its MIT notice rather than rediscovered.
- **vcpkg** (Microsoft, MIT) was the strong alternative. It has maintained recipes for Qt 6, KF6
  (Kirigami's recipe is already patched for static builds), FFmpeg and ICU, with Windows ARM64
  and static triplets. It was rejected because it trails upstream by weeks (Qt 6.12.0 against our
  6.12.1, Kirigami 6.31 against our 6.32), and keeping pace would mean ever more overlay ports.
  It also has no Renovate support we could find, and it is one more tool to trust.
- **KDE Craft** chooses the Qt version and has no Windows on ARM. **Nix** has no native Windows.
  **Conan** has no KDE recipes.

**Where it lives.**

- **A new repository, `jmap-world/zganda-platform` — chosen.** It has its own CI, Renovate and
  GHCR package, written to zganda's conventions, as divbast's `native-tools` is to divbast's.
- **A directory inside zganda** was rejected. It would touch the same CI, Renovate and
  documentation files as the stage work in progress, which another agent is carrying out.

**How zganda chooses a build.**

- **Pinned by digest, moved by Renovate — chosen.** Every zganda commit rebuilds exactly,
  bisecting works, and a platform build that breaks zganda is caught on its bump pull request.
- **"The latest build of the last 24 hours"** was rejected. Two builds of one commit could differ,
  and one bad platform would break every branch at once.

**What the daily builds rebuild.**

- **Changed layers, plus a weekly cold rebuild of each platform that must reproduce what was
  published bit for bit — chosen.**
- **Everything cold every day** was rejected: hours of scarce macOS runner time each day.
- **Changed layers only** was rejected: nothing would prove the chain still builds from nothing
  or reproduces.

**How the builds are run.** The measurements and reasons are in
[`2026-12-17-ci-split-design.md`](2026-12-17-ci-split-design.md).

- **A workflow per platform, each variant a chain of layers saved as each finishes — chosen.**
  One platform cannot hold back another, a failure costs one layer of one variant, and the next
  try starts from that layer. It means more small jobs, each with its setup time.
- **One long job per variant** was rejected: Windows comes near a job's 6-hour limit, and a late
  failure builds everything again.
- **One workflow for every platform** was rejected: a layer would wait for the slowest platform,
  and no platform could be run again until the whole run ended.

## 5. Decisions

### 5.1 Toolchains

| Platform | Compiler and linker | C++ library | Build environment |
| --- | --- | --- | --- |
| macOS arm64 | LLVM's official release build, at the major version rustc uses (23 today); `ld64` | The system's libc++ | The runner, with a pinned Xcode version selected for its SDK |
| Linux x64, arm64 | The same LLVM release; `lld` | LLVM's libc++, built from the same release's source with the platform's hardening, **linked statically** | An `ubuntu:24.04` container pinned by digest, on the native runner (glibc 2.39) |
| Windows x64, arm64 | MSVC from a pinned Visual Studio Build Tools release, installed by each job beside the runner's Visual Studio; the Windows SDK as the runner image provides it, unpinned and recorded per build | MSVC's library and VC runtime linked statically (`/MT`); the Universal CRT taken from the system at the final link, the hybrid runtime Qt 6.12 names `static_compiler_runtime` | The runner |

- LLVM comes in pinned by checksum and verified against upstream's OpenPGP signature and
  Sigstore attestation, as rustup's Rust already is. Renovate moves it. A check fails if rustc's
  LLVM is newer than the platform's.
- **The platform publishes its toolchain as a layer** (clang, lld, llvm-ar and the other tools
  the builds use and, on Linux, libc++). zganda compiles and links with it, so the compiler and
  the libraries always match.
- **On Linux, libc++, libc++abi and libunwind are built from `llvm-project`'s source** of the
  same release, with the platform's hardening flags and libc++'s fast hardening mode, and so are
  compiler-rt's builtins and its C start and end objects. The ones in LLVM's release archive
  carry no control-flow protection marks and no stack protector, and a binary that links any of
  their objects loses its IBT/SHSTK or BTI/PAC marking.
- **On Windows, MSVC comes from one pinned Visual Studio Build Tools release** (§3), the newest,
  which Renovate moves. `[msvc]` of `pins/environment.toml` holds the release, its fixed-version
  bootstrapper with its SHA-256, and the version `cl` prints for it. Each Windows job installs
  the release's default MSVC toolset into a directory of its own, beside the runner's Visual
  Studio, enters it with that installation's `vcvarsall.bat`, and refuses to build unless `cl` is
  the pinned version. The compiler's full version (`_MSC_FULL_VER`) in every Windows layer's
  identity comes from the pin, so every Windows job of a run uses the same compiler by
  construction. Renovate reads the releases from Microsoft's manifests in `microsoft/winget-pkgs`;
  its update fills the bootstrapper and the compiler from Microsoft's manifests of the new release
  (`src/build-tools-pin.ts`) and the SHA-256 from the bootstrapper itself. A release that keeps the
  compiler leaves every identity as it was. Installing takes about 1.5 minutes on Windows x64 and
  2 minutes on Windows arm64.
- **The Windows SDK is the runner image's own, unpinned.** Each Windows runner's probe reads it
  before the identities are computed; it is part of every Windows layer's identity, so an image
  update that changes it rebuilds those layers at that platform's next run. The SDK, the toolset
  directory and `_MSC_FULL_VER` each job found are written to the layer record, the SBOM and the
  toolchain layer's `toolchain.json`.
- **Windows release variants keep `/GL`.** `/GL` objects link only with the compiler that made
  them, and MSVC cannot be redistributed, so zganda's Windows build compares its own
  `_MSC_FULL_VER` with the one `toolchain.json` records, and stops with a message naming both
  when they differ. zganda installs the same Build Tools release, so the two agree, and a
  platform bump that moves the compiler moves zganda's with it.
- **On macOS, QtPdf is built with the same LLVM as every other library**, with the variant's
  flags, ThinLTO included, so its archives hold LLVM 23 bitcode that joins the cross-language
  link. Qt WebEngine's macOS build accepts only AppleClang, and Chromium's Apple toolchain takes
  no flags from CMake; three patches change both. Chromium's own ThinLTO stays off: it needs
  `lld`, and its split LTO units are bitcode `ld64` cannot link.
- Rust stays pinned in zganda, for zganda.
- The platform pins a stable Rust of its own, for its smoke test alone. It is a separate fact,
  moved by Renovate on the same schedule *(builder's call)*.
- zganda's check that rustc's LLVM is no newer than the platform's applies to its stable
  toolchain. The dated nightly that builds the fuzz targets is outside it (§9, item 8).

### 5.2 Variants

Fifteen variants per build:

| Platform | Release levels | Debug | ASan+UBSan |
| --- | --- | --- | --- |
| Linux x64 | `x86-64-v2`, `x86-64-v3` | at v2 | at v2 |
| Linux arm64 | `armv8-a`, `armv8.2-a` with RCpc | at armv8.0 | at armv8.0 |
| Windows x64 | `x86-64-v2`, `x86-64-v3` | at v2 | — |
| Windows arm64 | `armv8.2-a` with RCpc only (Windows 11 24H2 needs ARMv8.1; every supported Windows ARM CPU is 8.2+) | at armv8.2 | — |
| macOS arm64 | `apple-m1` | at apple-m1 | — |

- **CPU levels.** The levels CI cannot run were dropped by the developer: `x86-64-v4` (AVX-512
  only on some x64 runners), Armv9.2-A and apple-m4 (no runner has those CPUs). The tools Qt runs
  during its build (moc, rcc, qmlcachegen, qmltc, qsb, lrelease) are built once per platform at
  the baseline level and shared by every variant of it. This lets any level build on any runner
  of its platform.
- **`armv8.2-a` includes RCpc** (`+rcpc` in C, C++ and Rust; `/arch:armv8.2+rcpc` on Windows),
  which makes acquire loads cheaper. It excludes the few Armv8.2 CPUs without it: NVIDIA Jetson
  Xavier, HiSilicon Kunpeng 920, Samsung Exynos M4 and Fujitsu A64FX; they run the `armv8-a`
  variant. Linux `armv8.2-a` is tuned for Neoverse N1, and macOS keeps `apple-m1` as its
  instruction set and is tuned for apple-m5.
- **Each kind has one purpose:**
  - **Release** ships, and is **performance first**.
  - **Debug** is for daily development.
  - **ASan+UBSan** is for fuzzing and the sanitizer test runs.
- **Release:**
  - `-O2`; ThinLTO inside the C and C++ libraries, which ship as bitcode archives; cross-language
    ThinLTO with Rust on macOS and Linux. QtPdf on macOS is the one exception (§5.1).
  - On Windows, `/O2 /GL` with `/LTCG` at zganda's link.
  - `NDEBUG`, so C assertions are compiled out as in every upstream release build.
  - Unused sections and identical code are dropped at the link (function and data sections,
    safe identical code folding, packed relative relocations on Linux).
  - No `-O3` in the libraries: under ThinLTO the final link's optimisation level decides the code
    generated. Profile-guided optimisation, if used, happens at the application's final link,
    not in the platform.
  - Release keeps only the hardening that costs about 1% or less AND that Chrome, Firefox, Apple
    and the major Linux distributions ship in their release builds. Release keeps no hardening
    beyond that: no automatic variable initialisation, no Spectre mitigations, no sanitizers and
    no assertions. Flags are chosen from what those projects are known to ship, not by measuring
    each one.
- **Debug:**
  - "Checked, lightly optimised": `-Og` (on Windows, light optimisation with `/Z7`) and full debug
    information, with frame pointers kept for profilers and stack traces.
  - Qt's and KDE's internal assertions are on (`QT_FORCE_ASSERTS`), so misuse of Qt from the shim
    or a bridge stops at the faulty call, and libc++ takes its extensive hardening mode.
  - The release C runtime is used on Windows (`/MT`, as in Release).
- **ASan+UBSan:**
  - Both Linux platforms only, where the fuzzers and the slow tests run.
  - Qt, KDE and the C libraries are instrumented, so a memory error inside Qt reached from a
    test or fuzz target is reported. They carry fuzzing coverage (`-fsanitize=fuzzer-no-link`),
    so a fuzz target sees inside them; a program that links no fuzzer still links.
  - Assertions are on (`QT_FORCE_ASSERTS`, libc++'s debug hardening mode). UBSan stays
    recoverable; fuzzers make it stop at the first report with `UBSAN_OPTIONS=halt_on_error=1`.
- **QML ahead of time.** `qmlcachegen` with its C++ generation and `qmltc` ship for every
  platform, so an application can compile its QML to C++ wherever Qt allows. The QML JIT stays
  at Qt's default, on where Qt supports it.
- **Hardening, in every variant:**
  - The standard set:
    - Linux and macOS: `_FORTIFY_SOURCE=3`, `-fstack-protector-strong`,
      `-fstack-clash-protection`, PIE, full RELRO with bind-now, and a non-executable stack.
    - The ASan+UBSan variants leave out `_FORTIFY_SOURCE`: fortified calls go to glibc's checked
      functions, which AddressSanitizer does not intercept, so it would miss errors in them. They
      keep the rest of the set.
    - Windows: `/GS`, `/guard:cf`, `/DYNAMICBASE`, `/HIGHENTROPYVA`, `/CETCOMPAT`.
  - Control-flow protection: `-fcf-protection=full` on x64, `-mbranch-protection=standard` on
    arm64.
  - The C++ library's fast bounds checks: `_LIBCPP_HARDENING_MODE=fast`, and MSVC's equivalent
    where it exists *(builder's call to name it)*.
  - Every published binary is checked for these before publishing (ELF, Mach-O and PE checks, in
    the spirit of divbast's `check-elf.sh`). `/GS` alone is checked in the flags, not in the
    binary: the static C runtime brings its own security cookie, so `/GS-` leaves no mark.
  - On Linux x64, every object of every static archive a layer builds is checked for IBT and
    SHSTK, so the layer that dropped a mark is the one refused. An exception names exact
    features in exact archives of one component, with its reason, and is refused once it
    excuses nothing. The one exception: FFmpeg's and dav1d's assembly lacks IBT (upstream's
    `x86inc.asm` marks SHSTK only), which Linux does not enforce in user space.
    The check covers binaries that can ship in an application. The toolchain layer's prebuilt
    LLVM tools and sanitizer runtimes run only at build or test time. They are named on an
    explicit list instead, and the release's OpenPGP and Sigstore signatures are their guarantee.
- **Oldest systems supported:**
  - Linux: glibc 2.39 (Ubuntu 24.04, Debian 13, RHEL 10 and newer).
  - macOS: 15 (`MACOSX_DEPLOYMENT_TARGET=15.0`).
  - Windows: 11 only.

### 5.3 Static linking

- Everything is static unless shown not to work. Shared regardless:
  - **Linux:** glibc; the graphics driver's EGL and GL; libwayland-client, with
    libwayland-cursor and libwayland-egl from the same package (Mesa's EGL loads its own copy,
    and two copies break).
  - **macOS:** Apple's frameworks.
  - **Windows:** system DLLs.
- **Shared on Linux by the developer's decision.** These could be static; each is linked shared
  for the reason the register (`docs/DEPENDENCIES.md`, "Shared, and why") gives:
  - libva, libva-drm and libdrm: FFmpeg has VAAPI, linked directly. With a static FFmpeg, Qt
    makes no stubs for libva, so the three are direct dependencies of the binary; libva loads
    the system's driver, which must match it.
  - libpulse: a direct dependency through libcanberra's PulseAudio driver, which KNotifications
    uses for notification sounds.
  - The system's GLib (libglib, libgobject, libgio, libgthread), used by qtbase, QtPdf and the
    speech-dispatcher client. One copy serves all three: two copies of GLib in one process
    break GObject's type registry.
  - The system's libmount, with libblkid, which KCoreAddons and KIO link.
- **Loaded at run time, never linked, on Linux:** OpenSSL's libssl, which Qt loads for KIO (the
  static OpenSSL inside libcups, §5.4, is kept apart from it), and libpipewire, which Qt
  Multimedia loads for sound when present.
- **When a library will not link statically,** it ships as a shared library inside the platform,
  found by run path. The failure is entered in zganda's `docs/REGISTER.md`, with what would let
  it go static, and that is retried each time its pin moves.
- **Static KDE plugins.** Kirigami, Kirigami Addons, the desktop style, Breeze and
  plasma-integration link statically into a CXX-Qt program on all three systems, with a patch set
  the platform carries (17 patches when first built, 4 of them from vcpkg): upstream exports neither
  the QML plugins nor the KDE Qt plugins of a static build. CXX-Qt's `link_qt_object_files` reaches
  none of the plugins. A program links through a small CMake project that finds the packages and
  imports the plugins as a C++ program would; the program's `build.rs` reads that project's link
  line through CMake's file API. KDE's own Qt plugins (Breeze's style, the Kirigami platform plugin,
  plasma-integration's theme) are named with `Q_IMPORT_PLUGIN` in C++.

### 5.4 What the platform contains

**Qt:**

- **Modules:** `qtbase`, `qtdeclarative`, `qtshadertools`, `qtsvg`, `qtimageformats`, `qtwayland`
  (Linux), `qtmultimedia`, `qtspeech`, `qttranslations`, plus `qttools`' translation tools as
  build tools only.
- **QtPdf**, built from Qt WebEngine's source with WebEngine itself off
  (`FEATURE_qtwebengine_build=OFF`). Qt WebEngine is released apart from Qt, with its own
  version line (6.140.0 builds against Qt 6.12.1), so it is its own pin. Without WebEngine its
  build needs neither Node.js nor `html5lib`.
- **Qt's OpenSSL** is off on macOS and Windows. On Linux Qt is built with OpenSSL loaded at run
  time, because KIO, which plasma-integration brings in, needs Qt's TLS classes. zganda's own TLS
  is `rustls` over `aws-lc-rs` on every platform.
- **Turned off:**
  - X11/xcb, so Linux is Wayland only.
  - **QML's own network access** (`-no-feature-qml-network`), so "the QML engine has no network"
    holds by construction. Kirigami does not compile without that feature; the platform carries a
    patch that guards Kirigami's remote icon loading with it.
  - Quick 3D, WebEngine, Designer plugins, examples and tests.
- **Kept:** accessibility everywhere; xdg-desktop-portal support and IBus support on Linux.
- **Qt Multimedia** uses the **FFmpeg backend everywhere**, built decode-only: no encoders, no
  network protocols, LGPL parts only. It plays audio and video attachments and drives the camera
  (§5.5). Hardware decoding uses VideoToolbox, D3D11 and VAAPI (VAAPI through the system's libva,
  a direct dependency, §5.3); AV1 decodes in software through dav1d. On Linux its audio goes
  through PipeWire, loaded at run time. Qt's FFmpeg back end reports as decodable only what it can also
  encode, so with a decode-only FFmpeg `QMediaFormat` lists nothing; the layer record lists the
  decoders FFmpeg was configured with, and consumers use that list.

**KDE:**

- **Libraries:** those the interface needs directly (Kirigami, Kirigami Addons, KI18n,
  KCoreAddons, KConfig, KIconThemes, qqc2-desktop-style, the Breeze style and its icons, Sonnet,
  and KImageFormats with AVIF, HEIF, JPEG XL, JPEG 2000, OpenEXR and camera raw), KNotifications
  (with SnoreToast on Windows and libcanberra for sounds on Linux) and KStatusNotifierItem on every
  platform, plasma-integration's platform theme and fcitx5-qt on Linux, and what these require on
  each platform: 34 components with Extra CMake Modules, of which 20 build on macOS, 21 on
  Windows and 33 on Linux.
  Of `kde/pins.toml`'s 31, KConfigWidgets, KXmlGui and KCMUtils are left out, since nothing kept
  requires them. All are static, with the patch set of §5.3.
- **Two KDE back ends are loadable modules upstream:** KWindowSystem's Wayland back end and
  `KIconEnginePlugin`. A static build would lose them, and with them Wayland window activation and
  KDE's icon theming. The platform's patches port both to static Qt plugins *(builder's call)*.
- **Sonnet:** Hunspell on Linux, and the system's spell checker on macOS and Windows.
- **Translations:** KDE's and Qt's own catalogues are built in every language they ship. This
  ends `KF_SKIP_PO_PROCESSING`.

**Libraries underneath**, completed from each module's configure summary and approved by the
developer:

- zlib, zstd, xz, bzip2, brotli
- libpng, libjpeg-turbo, libwebp, libtiff, dav1d, libavif, libheif with libde265, libjxl with
  highway and lcms2
- for KImageFormats' further formats: OpenJPEG (JPEG 2000), OpenEXR with Imath, libdeflate and
  OpenJPH, and LibRaw
- HarfBuzz, FreeType, ICU, PCRE2, Hunspell
- gettext's libintl (macOS and Windows, built from source; on Windows with GNU libiconv) and its
  tools `msgfmt` and `msgmerge` (built with libintl on macOS; on Windows MSYS2's own, at build
  time only and never packed)
- **Linux only:** fontconfig and expat, libxkbcommon, libdbus (linked by Qt), libcups with a
  static OpenSSL, libcanberra with libvorbis, libogg and libltdl, the speech-dispatcher client,
  the Wayland protocols
- FFmpeg, with dav1d for AV1

The complete register, with versions, licences, alternatives and the developer's decisions, is
`docs/DEPENDENCIES.md`. QtPdf uses Chromium's bundled third-party libraries on every platform,
not the platform's, with one exception: on Linux it uses the system's shared GLib (§5.3), which
Chromium does not bundle.

**Data** (fetched, not built: upstream release files at pinned versions, checked against sha256
values written in the pin table, and recorded in the SBOM as data):

- The complete Noto family, CJK included, loaded as application fonts, on every platform. They are
  a fallback that guarantees every script renders; the interface font remains the desktop's, and
  every system font remains available.
- LibreOffice's Hunspell dictionaries, bundled on Linux only.

The fonts and the dictionaries are two layers, so that only the Linux variants carry the
dictionaries.

**Not in the platform:**

- The C bundled inside zganda's Rust crates (SQLite in `rusqlite`, AWS-LC in `aws-lc-rs`).
  `Cargo.lock` pins them, and Cargo builds them. The platform exports its compiler, flags and CPU
  level, so they compile exactly as the platform's own C does. zganda's SBOM lists them, and a
  release SBOM merges zganda's with the platform's.
- QR decoding: whichever stage adds QR codes chooses that library. The platform supplies only the
  camera.

### 5.5 Desktop integration

- **Notifications with actions and a tray or menu-bar icon** come through KNotifications and
  KStatusNotifierItem: D-Bus on Linux, SnoreToast on Windows.
- **Printing** uses Qt Print Support, with CUPS on Linux.
- **Text-to-speech** uses Qt TextToSpeech: AVSpeechSynthesizer on macOS, WinRT voices on Windows,
  speech-dispatcher on Linux.
- **The camera** uses Qt Multimedia's capture.
- **Linux desktops.** zganda must integrate properly with:
  - **KDE Plasma:** plasma-integration built in.
  - **GNOME:** portal file dialogs, the dark or light setting through the portal, IBus.
  - **The Wayland tiling compositors** (Sway, Hyprland, niri).
  - **COSMIC.**

  Distribution Qt plugins cannot be loaded into our Qt, so every integration is built in, each
  the established way for its desktop *(builder's call, from the developer's direction that this
  part be done well before it can be tested live)*:

  | Concern | Plasma | GNOME | COSMIC and the tiling compositors |
  | --- | --- | --- | --- |
  | Platform theme (palette, fonts) | plasma-integration's KDE theme, which Qt picks by itself | Qt's `xdgdesktopportal` theme over its built-in GNOME theme | Qt's `xdgdesktopportal` theme |
  | Dark or light | `kdeglobals`, read by plasma-integration | the portal's `color-scheme` | the portal's `color-scheme` |
  | File dialogs | KIO's KDE dialog, in the process | the portal (GNOME's backend) | the portal (the desktop's backend) |
  | Window decorations | server-side, through `xdg-decoration` | client-side, qtwayland's `adwaita` plugin | server-side where offered, else qtwayland's `bradient` |

  zganda chooses the theme at start, unless the user has set `QT_QPA_PLATFORMTHEME`.
  - When `XDG_CURRENT_DESKTOP` names `KDE`, it sets nothing, and keeps Plasma's own integration
    (no `PLASMA_INTEGRATION_USE_PORTAL`).
  - On every other desktop it sets `QT_QPA_PLATFORMTHEME=xdgdesktopportal`. Left to itself, Qt
    6.12 picks its GNOME theme on GNOME, which sends no file dialog to the portal. Elsewhere it
    picks its generic theme, which follows neither the portal's colour scheme nor its file
    dialog. The portal theme reads both from the portal and keeps the theme Qt would have picked
    for everything else (`docs/CONSUMING.md`).

  On every desktop:
  - Input methods use Wayland's `text-input-v3`, Qt's built-in IBus support, and Fcitx 5's Qt
    plugin (fcitx5-qt), built statically against our Qt, for Fcitx 5 where text-input does not
    reach it, as on GNOME.
  - A window raised from a notification gets focus through `xdg-activation`, which KWindowSystem's
    Wayland back end, ported to a static plugin (§5.4), provides.
  - Breeze icons are built into the binary as a resource, so no icon is missing on a desktop
    without them.
  - Accessibility goes through AT-SPI over D-Bus.
  - The tray icon is a StatusNotifierItem. GNOME shows it only with the AppIndicator extension,
    which is how GNOME works and is accepted.
  - Fontconfig is static but reads the system's own configuration in `/etc/fonts` and the
    user's, so the user's fonts and settings apply; the platform's fonts are added, never
    substituted.

  What can be checked without a live desktop is checked by the smoke test (§5.8). Each desktop is
  then checked on a live session in zganda's adoption stage (§5.10).

### 5.6 Pipeline

**Repository** `jmap-world/zganda-platform`, public, written to zganda's conventions:

- mise pins every tool; just runs the recipes; scripts are TypeScript on Bun (native on Windows
  ARM64 since Bun 1.3.10).
- Actions are pinned by commit; actionlint, zizmor, pinact and REUSE run; `permissions: {}` is the
  default; Renovate runs self-hosted with a three-day minimum age and merges itself; a stall check
  watches the scheduled builds.

**The pin table** is the one place every component is named. Each entry gives:

- the upstream source address, version and sha256 (or commit), with a Renovate marker;
- the layer the component belongs to;
- the configure options common to all platforms, and those for each platform and variant;
- any patches, each pinned by sha256.

Renovate custom managers move versions; a post-upgrade task fills in checksums, never
overwriting a value already set (as divbast's `divbast-pins` does).

**Layers.** Each layer is one job per variant (or per platform, when it does not depend on the CPU
level), roughly:

1. toolchain
2. base libraries
3. ICU
4. codecs and FFmpeg
5. Qt's build tools at the baseline level, part one: qtbase and qtshadertools
6. Qt's build tools, part two: qtdeclarative and qttools' translation tools
7. Qt, part one: qtbase and qtshadertools
8. Qt, part two: qtdeclarative
9. Qt, part three: the other modules
10. QtPdf
11. KDE
12. fonts, built once for all platforms
13. dictionaries, built once and part of the Linux variants only

The toolchain and both parts of Qt's build tools are built once per platform, the fonts and the
dictionaries once, and the other eight per variant: 137 layer builds when every platform is built
from nothing.

A layer's **identity** is a hash of:

- its pin-table entries, patches and recipe code;
- the identities of the layers beneath it;
- the variant;
- the environment: the container digest, the Xcode version and, on Windows, the pinned
  compiler's `_MSC_FULL_VER`, which are pinned; on Windows the Windows SDK version the runner
  provides; and on Linux the versions of the packages the layer installs with apt. The apt
  packages carry no version in the pin table: apt installs what the pinned image's archive offers
  that day. Like the Windows SDK, they are read on a runner before the identities are computed,
  so a changed package rebuilds the layers that use it instead of reusing a stale one.

The runner image's own version is left out, because it changes weekly; anything it supplies that
matters is pinned, or read and recorded (the Windows SDK, apt packages on Linux), and so part
of the identity. Every layer is
planned to finish well under the 6-hour limit on its slowest runner, with a job timeout set below
it. The slowest runner is Windows x64, two to four times slower than the others on Qt. There Qt's
build tools took 235 minutes as one layer, so they are two. The variant's Qt holds the same
modules and more, so it is three: qtdeclarative alone took about two hours there. Any layer over
200 minutes is split further. Sources come as release
tarballs rather than git checkouts, and build directories are removed between steps. On Windows
the builds run on `D:`, because the static `qtdeclarative` build needs about 40 GB and Windows
x64 has less than that free on `C:`.

**The workflows.** Each platform has its own workflow, which runs on a schedule and can be started
by hand for one variant or all of them:

1. Compute every layer's identity for the platform.
2. Build the platform's host tools when any is missing, then each variant as a chain of its
   layers, building only the layers whose identity is not stored. No variant waits for another,
   and no platform for another.
3. Run the smoke test (§5.8) on each variant, then write its SBOMs.
4. Attest and publish each variant on its own.

A shared workflow builds the fonts, the dictionaries and each platform's host tools some hours
before the platforms start, as a head start and not a gate: a platform builds whatever is still
missing itself. The builds are spread over the day, with Windows last since its host tools take
longest, and each workflow starts a second time later in the day to build what the first start
did not finish; `docs/ARCHITECTURE.md` gives the day. zganda's Renovate then opens the bump pull
request for each variant that moved.

- **Saving.** On `main`, each layer is pushed and signed as soon as it is built, and a later job,
  run or day takes it from there. On another branch nothing is pushed; a run there may also take
  a layer from an artifact of an earlier run of the same branch, and `main` never does.
- **Each variant publishes alone.** A variant is released when its layers are stored and signed,
  its smoke test passed, its SBOMs are valid and no cold rebuild holds one of its layers; its tag
  moves last. A variant whose layers did not change gets no new index. Nothing about any other
  variant is considered, so variants may be at different versions. One that fails keeps its last
  release, and the stall check reports it once it has gone too long without passing
  (`STALL_HOURS` in `src/publish/stall.ts`). A component that cannot be built at all on one
  platform therefore holds back only that platform's variants, which keep their last releases,
  and zganda's pin for them stays where it is until the gap is fixed; the gap is brought to the
  developer.
- **A pull request runs the quick checks only** (`just ci`). A change that breaks a build, a
  Renovate update among them, is found by the scheduled builds after it merges, and costs only
  the variants it breaks, which keep their last releases.
- **Linux packages.** Every Linux job takes its apt packages from one snapshot of Ubuntu's
  archive per day, so that packages updated during the day do not make the layers built before
  useless to the jobs after.
- **Retries.** Steps that use the network are tried several times with a growing wait;
  compilation is not. The second start covers what no step can retry.
- **Weekly**, each platform is rebuilt from nothing, one platform a day, and each result is
  compared with the stored artefact of the same identity. **A difference holds the variants made
  of that layer at that identity:** none of them is released until a later cold rebuild
  reproduces the layer or its identity changes. What is already published stays usable.

**Reproducibility measures** *(builder's call on the full list)*:

- `SOURCE_DATE_EPOCH` and `-ffile-prefix-map`;
- deterministic archives: `ar D`, `ZERO_AR_DATE`, and `/Brepro` with deterministic PDB paths on
  Windows;
- sorted tar files with fixed times, modes and owners, gzipped at level 9 with no time and an
  unknown operating system in the gzip header;
- the network off during the build steps wherever the platform allows it.

**Paths of the build machine** are refused in every text file of a layer and in the data its
programs and shared libraries load; static archives are covered by the smoke test, built against
the layers unpacked at another path. Debug sections and symbol tables (ELF's `.symtab` and `.strtab`,
Mach-O's debug sections) are not searched: they never reach memory, and assemblers write their
input paths there. An exception names one component and one exact string, with why it is
harmless, as for gettext's relocatable prefix.

### 5.7 Publishing and provenance

- **Where:** GHCR, as OCI artefacts pushed with oras, at `ghcr.io/jmap-world/zganda-platform`.
  - Each layer is an artefact. Each variant is an index of its layers.
  - SBOMs and attestations are attached as referrers.
  - **Nothing is ever deleted,** so every digest zganda's history names stays fetchable.
- **SBOM:** one internal record is written from the pin table and the build records (not by
  scanning), and both **CycloneDX 1.7** and **SPDX 3.0** are produced from it. A check confirms
  the two agree and that every element of CISA's 2026 minimum elements is present in each.
  - CycloneDX carries pedigree (patches and commits), formulation (the recipe, the flags and,
    on Windows, the MSVC toolset and SDK the build used, on Linux the apt packages installed and
    their versions) and VEX statements for code left out, such as FFmpeg's encoders.
  - Each document is checked by its format's own validator: CycloneDX CLI for CycloneDX, and
    spdx3-validate, which also runs SPDX's SHACL shapes, for SPDX.
  - Components built but not run on hardware would be marked as such; with the levels chosen,
    there are none.
- **Provenance:** GitHub artifact attestations for build provenance and for each SBOM, signed
  through Sigstore by `publish.yml` on `main`, the one workflow that pushes and signs layers and
  indexes; the jobs that build hold no right to push or sign. Consumers verify them with
  `gh attestation verify --signer-workflow`, as divbast does.

### 5.8 The smoke test

A small Rust and CXX-Qt program, built against each variant the way zganda is. It checks:

- A Kirigami window opens offscreen, with Addons, Breeze and the desktop style, and the KDE
  icon theme finds a Breeze icon.
- Every QML module imports.
- A sample of each image format decodes; a PDF page renders; a video frame and an audio packet
  decode.
- A QML request for an `http` URL fails because the feature is absent.
- No X11 or xcb symbol is present.
- The list of shared libraries the binary needs equals the expected list for its platform (as
  divbast's `needs.txt` does).
- The hardening flags are present (§5.2).
- Translations load.
- On Linux, under a headless Wayland compositor and a private D-Bus session with a mock portal:
  - the window maps;
  - on every desktop but `KDE`, the portal's dark setting turns Qt's colour scheme dark, and a
    later change turns it light;
  - on every desktop but `KDE`, a file dialog is sent to the portal;
  - for each desktop name (`KDE`, `GNOME`, `COSMIC`, `sway`), Qt chooses the theme and the
    decoration the table in §5.5 names;
  - fontconfig reports a font installed in the runner's system font directory, and applies the
    user's own configuration;
  - KWindowSystem's Wayland back end is in use, and under a compositor that offers
    `xdg-activation` an activation token arrives.
- Every platform theme, decoration, shell integration and input context plugin of §5.5 is linked
  into the binary.

Every variant runs it on its own runner; ASan variants run it under the sanitizers.

### 5.9 Working on the platform repository

- **The developer creates** the repository, its GHCR package and the self-hosted Renovate app's
  credentials.
- **The builder pushes freely to its own work branches**, and builds one by starting a platform's
  workflow on it by hand, since Linux x64 and both Windows platforms can only be built on GitHub's
  runners. `main` changes only through a pull request the developer approves, one per milestone
  (for example, the toolchain and base libraries on all five platforms). Nothing is published to
  GHCR before the first such merge.
- **Dependencies:**
  - The repository keeps a dependency register, `docs/DEPENDENCIES.md`, in the manner of
    zganda's: every component, tool and apt package, worked out from each module's configure
    summary and the spikes, with its version, licence, why it is needed, and the alternatives
    where there is a choice.
  - The developer has approved the list, deciding each entry that involved a choice; the register
    records each decision. Anything found later goes to the developer on its own.

### 5.10 zganda's side

- **A new stage, "Platform adoption",** is inserted into the umbrella between two stages without
  renumbering the others; for example 2.5, or whichever gap it lands in. It has its own SPEC, PLAN
  and pull request. It starts when the platform publishes every variant and the stage in progress
  at that point has closed (rule 14). It is needed by the stage after it.
- **What that stage does:**
  - Add one file naming the platform digest for each variant, which Renovate moves through
    GHCR's digests.
  - Add a `just platform` recipe that pulls the variant needed, verifies its attestation and
    unpacks it under `build/`. A development build defaults to Debug; release builds take a
    Release level.
  - Point CXX-Qt's qmake lookup, `build-support/qmake.rs`, and the C compiler at the platform,
    and link the way the smoke program does (`docs/CONSUMING.md` in the platform repository): the
    plugins through a CMake project read by CMake's file API, KDE's Qt plugins named with
    `Q_IMPORT_PLUGIN`, libc++ named on the Rust link line on Linux, and on Windows the C runtime
    flags `WINDOWS_CRT` names.
  - Follow the platform's consumer guidance (`docs/CONSUMING.md`): no per-library `-O3`; the
    system allocator, tuned (glibc's `M_ARENA_MAX` and `malloc_trim`, the Windows Segment Heap),
    with mimalloc v3 in secure mode as the fallback and the system allocator under ASan;
    profile-guided optimisation at zganda's final link, MSVC PGO first, then AutoFDO or BOLT on
    Linux, once a training workload exists.
  - Remove Homebrew's Qt, llvm and gettext, the aqtinstall steps, `kde/` and `tools/kde.ts`.
  - Rewrite `ARCHITECTURE.md` §13 (its statement that "Qt is not built from source" changes) and
    `docs/PLATFORMS.md`.
  - Test the register's Qt rows again. The X11 row and probably the refusing network factory
    should go.
  - Build the macOS deployment target 15.0.
  - Run zganda's Linux CI gate and release builds inside the platform's pinned `ubuntu:24.04`
    container, whose digest the toolchain layer records. What zganda links on Linux then matches
    what the platform was built against, and the glibc 2.39 floor holds. A Debug build on a
    developer's newer distribution may run outside it *(builder's call)*.
  - Verify §5.5 on live sessions (rule 16): Plasma, GNOME, a tiling compositor and COSMIC, input
    methods through text-input, and Windows. This is the one point where the developer runs live
    checks; the platform itself ships on its automated smoke tests.
- **Until then** nothing in the zganda repository changes. This document lives on its own branch
  and worktree.

## 6. Coordination

The platform's repository, builds and Renovate are independent of zganda's. The only shared
moment is the adoption stage, which waits for the stage in progress to close. Windows variants
are built and smoke-tested from the start, although zganda's own Windows work stays at stage 62.
Only the platform moves early.

## 7. What is decided and by whom

All of §5 is the developer's, except where marked *(builder's call)*. The builder's calls, for the
developer to check while reading:

- where zganda's Linux builds link (§5.10);
- the platform's own Rust pin for its smoke test (§5.1);
- how the ASan variants follow the fuzz nightly's LLVM, if they must (§9, item 8);
- naming MSVC's library hardening switch (§5.2);
- how each Linux desktop is integrated, and the headless checks of it (§5.5, §5.8);
- porting KWindowSystem's Wayland back end and `KIconEnginePlugin` to static plugins (§5.4).

Decided by the developer: MSVC pinned through the newest Build Tools release, which Renovate
moves, and the Windows SDK unpinned (§5.1), OpenSSL on
Linux only (§5.4), the Kirigami patch that keeps QML's network access off (§5.4), and every
entry of the dependency register that involved a choice, among them the system's GLib, libmount
and libpulse and the directly linked libva on Linux (§5.3), apt packages without versions
(§5.6), Chromium's own libraries inside QtPdf (§5.4), and QtPdf on macOS built with LLVM like
every other library (§5.1). `docs/DEPENDENCIES.md` records each.
The developer also decided how the builds are run (§4, §5.6): a workflow per platform, each
variant published alone, a pull request that runs the quick checks only, the builds spread over
the day with a second start, retries, and one snapshot of Ubuntu's archive a day
([`2026-12-17-ci-split-design.md`](2026-12-17-ci-split-design.md)).

## 8. Left to the builder

- Each underlying library's configure options, within the register the developer approved.
- How layers are cut, provided each finishes well within 6 hours on its slowest runner.
- The exact OCI media types, tags and annotations; the layout of the index.
- The full set of reproducibility flags per toolchain.
- How the pinned Xcode is selected, how the pinned MSVC is installed and entered, and how the
  runner's Windows SDK is recorded.
- How each build tool is pinned, within the places the register names (`mise.toml`, a
  `[[tool]]` entry, or an `[[apt]]` package in the Linux container).
- The mapping table from CISA's 2026 elements to fields in each format.

## 9. Unknowns

The spikes answered items 1–4, 6 and 8; `docs/SPIKES.md` holds the evidence, and §5 states what
follows from it.

1. Static KDE plugins linked through CXX-Qt into a Rust program, on all three systems: they link,
   with a patch set and a CMake-probe link route (§5.3).
2. QtPdf built statically: it builds on all five platforms, with MSVC on Windows, with AppleClang
   on macOS and with LLVM 23 on Linux (§5.1, §5.4).
3. A static FFmpeg in Qt Multimedia: it works; three files that name FFmpeg's location are
   rewritten to relative paths before packing.
4. libc++ for Linux: LLVM's release archives carry it, built with PIC but without hardening, so
   the platform builds it from the same release's source (§5.1).
5. **Open:** input methods under Wayland text-input with our own Qt, on each desktop in §5.5.
   Checked live in the adoption stage (§5.10).
6. Time and disk: the slowest runner is Windows x64, not macOS; with Qt's build tools in two
   layers every layer fits under the job limit, and the Windows builds need `D:` (§5.6).
7. **Open:** what breaks the first weekly bit-for-bit comparison.
8. The ASan runtime that rustc's nightly links into a fuzz target accepts C++ instrumented by the
   platform's LLVM, so the ASan variants use the platform's LLVM. Should a nightly on a newer
   LLVM major ever refuse it, the ASan variants are built with the LLVM major of the nightly that
   zganda's fuzzers pin, read from zganda by the platform's workflow rather than pinned a second
   time *(builder's call)*.

## 10. Later

- `x86-64-v4`, Armv9.2-A and apple-m4 builds, once runners with those CPUs exist.
- Merging the platform's SBOM into zganda's release SBOM, at packaging (stage 67).
