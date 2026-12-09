# Dependencies

Every component the platform builds or fetches, every tool its builds and tests run, and every
package its Linux container installs. A component that is not listed here is not built. The
design ([`superpowers/specs/2026-12-09-zganda-platform-design.md`](superpowers/specs/2026-12-09-zganda-platform-design.md),
§5.4 and §5.9) names what the platform contains; this register completes it from each module's
configure summary and from the spikes ([`SPIKES.md`](SPIKES.md)).

zganda's rule 3 governs adoption here too: an established library before code of our own, and no
component, tool or package without the developer's approval. The pin table under `pins/` is the
one place a version is written; this file says what is pinned and why, and the pin says at which
version.

## How to read the register

- **Version judged** is the current upstream release, read from the project's own release page,
  tag list or download directory on 2026-12-09, with its release date where upstream publishes
  one. Qt 6.12.1, KDE Frameworks 6.32.0, Qt WebEngine 6.140.0, LLVM 23.1.5 and FFmpeg 9.0.3 are
  the versions the spikes built. The pin takes the newest release that is at least three days
  old when it is written (Renovate's minimum release age); a release marked "under three days"
  below waits.
- **Licence** is the SPDX expression of what the platform ships from the component, read from its
  licence files. The pin's `license` records the expression for the exact tarball; an entry
  whose files carry several licences names the main ones.
- **Layer** is one of the layers of the design's §5.6: `toolchain`, `base`, `icu`, `media`,
  `qt-tools`, `qt`, `qtpdf`, `kde`, `fonts`, `dictionaries`.
- **Platforms**: `all` is the five platforms; `Linux`, `macOS` and `Windows` name both
  processors of a system; `Windows x64` and the like name one.
- **Status** is one of:
  - **for approval:** no real choice is involved; the developer approves these entries together;
  - **awaiting the developer's decision:** the entry involves a choice; the recommendation is
    stated, and the alternatives are in the row;
  - **approved:** the developer has approved it (recorded with the date).

Everything is linked statically unless the section "Shared system libraries" lists it. Each
component is configured for what zganda needs; the options themselves belong to the pin table
(Tasks 12 to 19), not here.

## Shipped components

### Toolchain

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LLVM release build: clang, lld, llvm-ar, llvm-nm, llvm-ranlib, llvm-objcopy, llvm-readobj, llvm-strip, llvm-symbolizer, compiler-rt | 23.1.5 | <https://github.com/llvm/llvm-project/releases> | Apache-2.0 WITH LLVM-exception | toolchain | The compiler and linker of every C and C++ build on macOS and Linux, at the LLVM major rustc 1.100.1 uses, for cross-language ThinLTO (§5.1). On Windows only `llvm-readobj` and `llvm-nm`, for the checks | all (Windows: two tools) | Xcode's AppleClang or the runner's Clang cannot optimise across into Rust (§3). For approval |
| libc++, libc++abi, libunwind, built from `llvm-project-23.1.5.src.tar.xz` | 23.1.5 | as above | Apache-2.0 WITH LLVM-exception | toolchain | The C++ library of the Linux builds, linked statically. The release archive's copies carry no control-flow marks and no stack protector (SPIKES.md, item 4), so they are rebuilt with the platform's hardening and `_LIBCPP_HARDENING_MODE=fast` | Linux | The archive's prebuilt copies strip IBT/SHSTK and BTI/PAC from every binary; libstdc++ cannot join a ThinLTO link with Rust's LLVM. For approval |

macOS uses the system's libc++, and Windows MSVC's library (§5.1). QtPdf on macOS is compiled with
the pinned Xcode's AppleClang; Xcode is an environment pin, not a component.

### Base libraries

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| zlib | 1.4, 2026-11-05 | <https://github.com/madler/zlib> | Zlib | base | qtbase (`system_zlib`), FreeType, libpng, KArchive, FFmpeg, libtiff, libcups | all | Qt's bundled copy: a second zlib for everything outside Qt. For approval |
| zstd | 1.6.0, 2026-11-23 | <https://github.com/facebook/zstd> | BSD-3-Clause OR GPL-2.0-only | base | qtbase (`zstd`: rcc's compressed resources and Qt Network's content decoding), libtiff, KArchive | all | For approval |
| xz (liblzma) | 5.8.5, 2026-12-03 | <https://github.com/tukaani-project/xz> | 0BSD | base | libtiff's LZMA codec, KArchive, FFmpeg's TIFF decoder | all | For approval |
| bzip2 | 1.0.8 | <https://sourceware.org/bzip2/> | bzip2-1.0.6 | base | FreeType (`.pcf.bz2` fonts), KArchive, FFmpeg's demuxers | all | For approval |
| Brotli | 1.2.1, 2026-10-21 | <https://github.com/google/brotli> | MIT | base | FreeType (WOFF2 fonts), qtbase (`brotli`: Qt Network's content decoding), libjxl | all | For approval |
| libpng | 1.6.59 | <http://www.libpng.org/pub/png/libpng.html> | libpng-2.0 | base | qtbase (`system_png`), FreeType's colour glyphs, KImageFormats | all | Qt's bundled copy, as for zlib. For approval |
| libjpeg-turbo | 3.2.1, 2026-10-27 | <https://github.com/libjpeg-turbo/libjpeg-turbo> | IJG AND BSD-3-Clause AND Zlib | base | qtbase (`system_jpeg`), libtiff, libheif | all | Qt's bundled copy. For approval |
| FreeType | 2.15.0 | <https://freetype.org/> | FTL OR GPL-2.0-or-later | base | qtbase (`system_freetype`): the font engine on Linux and Qt's fallback engine elsewhere; fontconfig | all | Qt's bundled copy. For approval |
| HarfBuzz | 15.2.0, 2026-11-19 | <https://github.com/harfbuzz/harfbuzz> | MIT-Modern-Variant | base | qtbase (`system_harfbuzz`): text shaping for every script (rule 21) | all | Qt's bundled copy. For approval |
| PCRE2 | 10.49, 2026-09-28 | <https://github.com/PCRE2Project/pcre2> | BSD-3-Clause WITH PCRE2-exception | base | qtbase (`system_pcre2`): `QRegularExpression`; glib | all | Qt's bundled copy. For approval |
| Expat | 2.11.0, 2026-11-23 | <https://github.com/libexpat/libexpat> | MIT | base | fontconfig's configuration parser | Linux | libxml2, which fontconfig also accepts, is larger. For approval |
| fontconfig | 2.18.4, 2026-11-18 | <https://gitlab.freedesktop.org/fontconfig/fontconfig> | HPND-sell-variant | base | qtbase (`fontconfig`): font discovery on Linux. Static, reading the system's and the user's configuration (§5.5) | Linux | For approval |
| libxkbcommon | 1.13.3, 2026-12-07 (under three days) | <https://github.com/xkbcommon/libxkbcommon> | MIT AND X11 | base | qtbase (`xkbcommon`) and qtwayland: keyboard maps under Wayland; fcitx5-qt. Built without X11 and without xkbregistry (which needs libxml2) | Linux | For approval |
| libdbus | 1.16.6 | <https://gitlab.freedesktop.org/dbus/dbus> | AFL-2.1 OR GPL-2.0-or-later | base | qtbase (`dbus`): portals, AT-SPI accessibility, IBus, notifications, the tray icon; QtPdf's Chromium base asks pkg-config for `dbus-1` | Linux | **Awaiting the developer's decision.** Recommended: the library alone, static, linked by Qt (`dbus_linked=ON`) and by QtPdf. Alternative: the system's `libdbus-1.so.3`, which Qt loads at run time (`dbus_linked=OFF`, as the spikes did) but QtPdf links, so it becomes a hard dependency anyway |
| libcups | 2.4.21, 2026-12-08 (under three days) | <https://github.com/OpenPrinting/cups> | Apache-2.0 WITH LLVM-exception | base | qtbase (`cups`): Qt Print Support's printer list and options on Linux (§5.5) | Linux | **Awaiting the developer's decision.** Recommended: static, built with `--with-tls=no --with-dnssd=no`, talking to the local `cupsd`, which reaches network printers itself; it then needs only zlib. Alternatives: the system's `libcups.so.2`, a hard dependency that brings its own TLS, Avahi and Kerberos libraries; a static libcups with TLS, which would link a TLS library the design keeps out. libcups 3 (3.0.5) has no PPD interface, which Qt uses |
| libmount and libblkid, from util-linux | 2.42.4 | <https://www.kernel.org/pub/linux/utils/util-linux/> | LGPL-2.1-or-later | base | KCoreAddons and KIO require libmount on Linux (`KMountPoint`, file system types); libblkid is libmount's dependency | Linux | **Awaiting the developer's decision.** Recommended: both libraries static, built with every util-linux program off and without SELinux or cryptsetup. Alternative: the system's `libmount.so.1` (part of util-linux, present on every glibc distribution), entered under "Shared, and why" |
| GLib | 2.90.2 | <https://gitlab.gnome.org/GNOME/glib> | LGPL-2.1-or-later | base | The speech-dispatcher client links it. qtbase (`glib`) and QtPdf (`webengine_system_glib`) find it by themselves if nothing turns them off (SPIKES.md, item 3) | Linux | **Awaiting the developer's decision** (see libspeechd): whether qtbase and QtPdf use it. Recommended: static, for libspeechd only, with `-DFEATURE_glib=OFF` and `-DFEATURE_webengine_system_glib=OFF`. Alternatives: static and used by qtbase and QtPdf; the container's shared GLib, as the spikes linked it by accident |
| libffi | 3.8.3, 2026-12-04 | <https://github.com/libffi/libffi> | MIT | base | GLib's GObject needs it to build | Linux | Comes and goes with GLib. For approval with GLib |
| libspeechd, from speech-dispatcher | 0.12.1, 2025-05-06 | <https://github.com/brailcom/speechd> | LGPL-2.1-or-later | base | qtspeech's speech-dispatcher plugin: text to speech on Linux (§5.5). Only the client library reaches the binary | Linux | flite, Qt's other Linux engine, brings its own voices and bypasses the desktop's speech settings. For approval |
| dotconf | 1.4.1 | <https://github.com/williamh/dotconf> | LGPL-2.1-or-later | base, build only | speech-dispatcher's `configure` requires it for the speech server, which is not installed | Linux | A recipe of our own that compiles only the client library would drop it and libsndfile. For approval |
| libsndfile | 1.2.2, 2023-08-13 | <https://github.com/libsndfile/libsndfile> | LGPL-2.1-or-later | base, build only | As dotconf; built with every external codec off | Linux | As dotconf. For approval |
| Hunspell | 1.7.6, 2026-10-26 | <https://github.com/hunspell/hunspell> | MPL-1.1 OR GPL-2.0-or-later OR LGPL-2.1-or-later | base | Sonnet's spell-checking back end on Linux (§5.4); macOS and Windows use the system's checker | Linux | Sonnet's other back ends: Hspell and Voikko serve one language each, and Aspell has fewer maintained dictionaries. For approval |
| libcanberra | 0.30, 2012 | <https://0pointer.de/lennart/projects/libcanberra/> | LGPL-2.1-or-later | base | KNotifications 6.32 requires it on Linux (`find_package(Canberra REQUIRED)`) to play a notification's sound | Linux | **Awaiting the developer's decision.** Recommended: not built; a patch of our own makes Canberra optional in KNotifications, and zganda plays any sound itself. Alternatives: libcanberra built statically with its PulseAudio driver built in, plus libvorbis, libogg and libltdl (unreleased since 2012, and it links libpulse); the system's shared `libcanberra.so.0` (the spikes' route), a hard dependency |
| GNU gettext: libintl and the tools `msgfmt` and `msgmerge` | 1.0, 2026-01-28 | <https://www.gnu.org/software/gettext/> | LGPL-2.1-or-later (libintl); GPL-3.0-or-later (the tools, build only) | base | KI18n's catalogue loading (libintl, §5.4); KDE's i18n macros run the tools for every project that finds KF6I18n (SPIKES.md, item 1). Linux takes libintl from glibc and the tools from apt | macOS, Windows | **Awaiting the developer's decision for Windows.** macOS: built from source with the platform's LLVM, for approval. Windows: see the question on gettext |
| GNU libiconv | 1.19.1 | <https://www.gnu.org/software/libiconv/> | LGPL-2.1-or-later | base | gettext needs an iconv on Windows, which has none; macOS and Linux have one in their C library | Windows | Comes with gettext built from source; awaiting the decision on gettext |

### ICU

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ICU | 79.1, 2026-10-22 | <https://github.com/unicode-org/icu> | Unicode-3.0 | icu | qtbase (`icu`): `QCollator`, `QLocale`, text boundaries and the legacy character sets of `QStringConverter`, which mail needs. Full data, every locale (rule 21) | all | A filtered data file would be smaller, at the cost of languages. For approval |

### Media: image codecs and FFmpeg

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| libwebp | 1.6.0 | <https://chromium.googlesource.com/webm/libwebp> | BSD-3-Clause | media | qtimageformats' WebP plugin (`system_webp`); libtiff's WebP codec | all | Qt's bundled copy. For approval |
| libtiff | 4.7.2, 2026-07-03 | <https://gitlab.com/libtiff/libtiff> | libtiff | media | qtimageformats' TIFF plugin (`system_tiff`): scanned documents and faxes sent as attachments. With zlib, libjpeg-turbo, zstd, liblzma and libwebp; no JBIG (GPL) and no LERC | all | **Awaiting the developer's decision.** Recommended: built. Alternative: no TIFF; such attachments are then shown as files only. The design leaves it "where wanted" |
| dav1d | 1.5.5, 2026-11-17 | <https://code.videolan.org/videolan/dav1d> | BSD-2-Clause | media | The AV1 decoder of libavif and libheif; FFmpeg's software AV1 decoder if chosen | all | libaom and libgav1, slower decoders. For approval |
| libavif | 1.4.2, 2026-05-26 | <https://github.com/AOMediaCodec/libavif> | BSD-2-Clause | media | KImageFormats' AVIF plugin (§5.4), decoding through dav1d only | all | For approval |
| libde265 | 1.1.3, 2026-09-14 | <https://github.com/strukturag/libde265> | LGPL-3.0-or-later | media | libheif's HEVC decoder: HEIC photos from phones | all | For approval |
| libheif | 1.23.7, 2026-10-26 | <https://github.com/strukturag/libheif> | LGPL-3.0-or-later | media | KImageFormats' HEIF plugin (§5.4; `KIMAGEFORMATS_HEIF`, off upstream by default), decoding only, with libde265, dav1d and libjpeg-turbo built in | all | For approval |
| Highway | 1.4.0, 2026-04-23 | <https://github.com/google/highway> | Apache-2.0 OR BSD-3-Clause | media | libjxl's SIMD layer | all | For approval |
| Little CMS (lcms2) | 2.20, 2026-10-31 | <https://github.com/mm2/Little-CMS> | MIT | media | libjxl's colour management (§5.4) | all | libjxl's bundled skcms, which the design did not choose. For approval |
| libjxl | 0.13.0, 2026-11-11 | <https://github.com/libjxl/libjxl> | BSD-3-Clause | media | KImageFormats' JPEG XL plugin (§5.4), with its threads and CMS libraries | all | For approval |
| FFmpeg, decode only, LGPL parts only | 9.0.3 (9.1 is out; Qt Multimedia 6.12.1's documentation names 9.0.2) | <https://ffmpeg.org/> | LGPL-2.1-or-later | media | Qt Multimedia's FFmpeg back end on every platform: audio and video attachments and the camera (§5.4). Hardware decoding through VideoToolbox, D3D11VA and DXVA2 | all | **Awaiting the developer's decision** on VAAPI and on AV1 through dav1d (the questions file). Recommended: VAAPI off; `--enable-libdav1d` on |

KImageFormats also builds its formats that need no library (DDS, PSD, XCF and the like). JPEG 2000
(OpenJPEG, on upstream by default), OpenEXR, LibRaw and JPEG XR stay off unless the developer
chooses otherwise.

### Qt

Qt's modules come from <https://download.qt.io/official_releases/qt/6.12/6.12.1/submodules/>, all at
6.12.1, licensed LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only (each module's own third-party code
under its own licence).

| Component | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- |
| qtbase | qt-tools, qt | Core, GUI, Widgets, Network, D-Bus, Print Support, Concurrent, Xml; the platform plugins (Wayland through qtwayland, cocoa, windows, offscreen). Without X11/xcb, SQL, Vulkan, GTK, libproxy, GSSAPI, libudev, journald; OpenSSL loaded at run time on Linux only. Its bundled double-conversion, md4c, BLAKE2, TinyCBOR and forkfd stay bundled | all | For approval |
| qtshadertools | qt-tools, qt | `qsb`, the shader compiler Qt Quick's build runs; its bundled glslang and SPIRV-Cross | all | For approval |
| qtdeclarative | qt-tools, qt | QML, Qt Quick, Quick Controls, Quick Test, the QML tools; `qml_network` and `qml_debug` off | all | For approval |
| qtsvg | qt | SVG icons (Breeze) and images | all | For approval |
| qtimageformats | qt | WebP and TIFF plugins against the platform's libraries; ICNS, TGA and WBMP | all | For approval |
| qtwayland | qt | The Wayland platform plugin, shell integrations, `text-input-v3`, `xdg-activation`, the `adwaita` and `bradient` decorations (§5.5); no compositor | Linux | For approval |
| qtmultimedia | qt | Playback and camera through FFmpeg (§5.4); spatial audio and Quick 3D off; GStreamer off | all | Its Linux audio back end awaits the developer's decision (PulseAudio or PipeWire) |
| qtspeech | qt | Qt TextToSpeech: speech-dispatcher on Linux, AVSpeechSynthesizer on macOS, WinRT on Windows; flite off | all | For approval |
| qttranslations | qt | Qt's own catalogues in every language (§5.4) | all | For approval |
| qttools, the translation tools only (`lrelease`, `lupdate`, `lconvert`) | qt-tools | Build tools: qttranslations and KDE's catalogues. Designer, Assistant, qdoc and lupdate's Clang parser are off. Licence of the tools: GPL-3.0-only WITH Qt-GPL-exception-1.0 | all | For approval |
| QtPdf, from Qt WebEngine's source | qtpdf | PDF attachments (`Qt6::Pdf`, `Qt6::PdfQuick`). Qt WebEngine 6.140.0 (Chromium 140), its own version line, from <https://download.qt.io/official_releases/qtwebengine/6.140/6.140.0/src/>; WebEngine itself and the PDF widgets off. Licence: LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only, with PDFium's and Chromium's third-party code (BSD-3-Clause, Apache-2.0 and others) | all | Which third-party libraries it takes from the platform awaits the developer's decision. For approval otherwise |

### KDE

The 31 libraries zganda's `kde/pins.toml` pins today, plus the ones the design adds (§5.4, §5.5).
Frameworks come from <https://download.kde.org/stable/frameworks/6.32/>, Plasma's from
<https://download.kde.org/stable/plasma/6.8.4/>. Licences are per file under REUSE; the main
expressions are given, and each package's pin records the expression of its tarball.

| Component | Version judged | Licence (main) | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- |
| Extra CMake Modules | 6.32.0 | BSD-3-Clause | Build: every KDE package's CMake modules | all | For approval |
| KConfig, KCoreAddons, KGuiAddons, KI18n, KColorScheme, KArchive, KWidgetsAddons, KIconThemes, KCrash, Sonnet, Kirigami, qqc2-desktop-style, KWindowSystem | 6.32.0 | LGPL-2.0-or-later AND LGPL-2.1-or-later | The interface's components and what they require, as in zganda's `docs/DEPENDENCIES.md`; KWindowSystem's Wayland back end and `KIconEnginePlugin` ported to static plugins | all | For approval |
| Breeze Icons | 6.32.0 | LGPL-3.0-or-later | The icon theme, built into the binary as a resource library (`WITH_ICONS_LIBRARY`, §5.5) so that no icon is missing on a desktop without it | all | Icons installed as files, found only where the desktop has them. For approval |
| Kirigami Addons | 1.16.2 | LGPL-2.0-or-later | Components Kirigami lacks | all | For approval |
| Breeze | 6.8.4 | GPL-2.0-or-later | The `QStyle` the desktop style paints with, built as a static plugin; KCMUtils made optional by the patch set | all | For approval |
| KNotifications | 6.32.0 | LGPL-2.0-or-later AND LGPL-2.1-or-later | Notifications with actions (§5.5): D-Bus on Linux, SnoreToast on Windows, the system's on macOS | all | Linux: Canberra awaits the developer's decision |
| KStatusNotifierItem | 6.32.0 | LGPL-2.0-or-later | The tray or menu-bar icon (§5.5); `WITHOUT_X11` | all | For approval |
| KImageFormats | 6.32.0 | LGPL-2.1-or-later | AVIF, HEIF and JPEG XL images (§5.4), and the formats that need no library | all | Further formats await the developer's decision |
| Plasma Wayland Protocols | 1.23.0 | LGPL-2.1-or-later AND MIT | Build: protocol files KGuiAddons and KWindowSystem generate code from | Linux | For approval |
| wayland-protocols | 1.50, 2026-10-29 | MIT | Build: KWindowSystem 6.32 needs 1.46 or later, Ubuntu 24.04 has 1.34 (SPIKES.md, item 1); built with Meson | Linux | For approval |
| KDBusAddons, KGlobalAccel, KCodecs, KItemViews, KConfigWidgets, KXmlGui, KService, Solid, KCompletion, KBookmarks, KJobWidgets, KIO, KCMUtils | 6.32.0 | LGPL-2.0-or-later AND LGPL-2.1-or-later | What plasma-integration requires (KIO and its chain); Solid with `UDEV_DISABLED`, KIO without libacl | Linux | For approval |
| plasma-integration | 6.8.4 | LGPL-2.0-or-later | The Plasma platform theme, built in as a static plugin (§5.5) | Linux | For approval |
| fcitx5-qt, the Qt 6 input-context plugin | 5.1.17 | BSD-3-Clause AND LGPL-2.1-or-later | Fcitx 5 input methods where text-input does not reach them, such as on GNOME (§5.5). Upstream offers `BUILD_ONLY_PLUGIN` and `BUILD_STATIC_PLUGIN`; X11 off. Needs ECM and libxkbcommon | Linux | **Awaiting the developer's decision.** Recommended: built. Alternative: not built; input methods through `text-input-v3` and IBus only |
| SnoreToast | 0.9.3 | LGPL-3.0-only | KNotifications' Windows toast back end; without it KNotifications falls back to D-Bus and Canberra, which Windows lacks. It is a separate program that KNotifications starts, so zganda will ship it beside its executable | Windows | For approval |

**Patches.** The KDE layer carries the patch set of SPIKES.md (item 1): 17 when first built, with
the two that drop modules replaced by static-plugin ports. Four come from vcpkg at commit
`c0706c6ec04ffaa774f72da8d661935ae65848b3`, under vcpkg's MIT licence, kept with their notice:
`kirigami/fix-static-dependencies.patch`, `ki18n/fix-qml-dependencies.patch`,
`kiconthemes/export-qml-modules.patch` and `kcolorscheme/fix-static-dependencies.patch`. The rest
are the platform's own, under its GPL-3.0-only. A patch making Canberra optional joins them if the
developer chooses so. For approval.

### Data

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Noto fonts, every family but CJK and emoji | `noto-monthly-release-2026.12.01` | <https://github.com/notofonts/notofonts.github.io> | OFL-1.1 | fonts | The fallback that guarantees every script renders (§5.4) | all | For approval |
| Noto Sans CJK and Noto Serif CJK | Sans 2.004, Serif 2.003 | <https://github.com/notofonts/noto-cjk> | OFL-1.1 | fonts | As above, for Chinese, Japanese and Korean | all | For approval |
| Noto Color Emoji | `v2026-09-24-unicode18_0` | <https://github.com/googlefonts/noto-emoji> | OFL-1.1 | fonts | As above, for emoji | all | For approval |
| LibreOffice's Hunspell dictionaries | `libreoffice-26.8.2.2` (26.8.3.1 is a release candidate) | <https://git.libreoffice.org/dictionaries> | Each dictionary's own (MPL, LGPL, GPL, BSD and others), recorded per dictionary | dictionaries | Sonnet's Hunspell back end on Linux (§5.4) | Linux | For approval |

## Shared system libraries

These stay shared, as spec §5.3 allows. On Linux their development files come from apt in the
container at build time; zganda's binary then needs their run-time packages on the user's system.

| Library | Package (build) | Why shared | Platforms | Status |
| --- | --- | --- | --- | --- |
| glibc (libc, libm, libresolv, the loader) | `libc6-dev` | The system's C library; glibc 2.39 is the floor | Linux | For approval |
| libEGL, libGL, libGLESv2 (libglvnd) | `libegl-dev`, `libgl-dev`, `libgles-dev` | The graphics driver's own, loaded through libglvnd | Linux | For approval |
| libwayland-client, libwayland-cursor, libwayland-egl | `libwayland-dev`, `libwayland-bin` (`wayland-scanner`) | Mesa's EGL loads its own libwayland-client, and two copies break (§5.3). The cursor and EGL libraries are thin layers over it from the same package, so they stay with it | Linux | For approval |
| libva, libva-drm, libdrm | `libva-dev`, `libdrm-dev` | Only if FFmpeg has VAAPI: a static FFmpeg makes them direct dependencies (SPIKES.md, item 3) | Linux | Awaiting the developer's decision on VAAPI |
| libpulse or libpipewire | `libpulse-dev` or `libpipewire-0.3-dev` | They load the sound server's own modules. With PipeWire, Qt loads the library at run time and it is no dependency of the binary | Linux | Awaiting the developer's decision on the audio back end |
| libssl and libcrypto (OpenSSL 3) | `libssl-dev` | Not linked: Qt loads them at run time for KIO's TLS (SPIKES.md, Decisions). The headers fix the interface Qt is built against | Linux | For approval |
| Apple's frameworks; Windows' system DLLs and the Universal CRT | — | The operating system's own (§5.3, `WINDOWS_CRT`) | macOS, Windows | For approval |

The spikes' Linux binaries also needed `libatomic.so.1` (QtPdf's link names `-latomic`). It comes
from GCC's run time; Tasks 16 and 17 link it statically or replace it with compiler-rt's atomics,
and the smoke test's list of needed libraries shows which.

## Shared, and why

Each library that will not link statically, with the evidence. The spikes (Task 2) found none:
every library they built linked statically. The libraries above are allowed to be shared by the
design and are not failures.

## Tools

Build tools, apart from the repository's own (Bun, just, uv, REUSE, actionlint, zizmor, pinact,
betterleaks, jq, CMake 4.5.1 and Ninja 1.13.2, already in `mise.toml` and approved with Task 1).
"Pinned in" says where the version is written: `mise.toml` when mise provides the tool on all
five platforms, otherwise a `[[tool]]` entry in `pins/environment.toml`, or an `[[apt]]` entry
there for the Linux container.

| Tool | Version judged | Upstream | Licence | Used by | Platforms | Pinned in | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Python | 3.15.3, 2026-12-08 (under three days; 3.15.2 until then) | <https://www.python.org/> | PSF-2.0 | QtPdf's build (3.8 or later), Meson, GLib's and fontconfig's generators, ICU's data build | all | `mise.toml` (`python`, python-build-standalone, which has a Windows arm64 build) | The container's Python 3.12 would give Linux a second version. For approval |
| Meson | 1.12.1, 2026-09-22 | <https://github.com/mesonbuild/meson> | Apache-2.0 | dav1d, libxkbcommon, fontconfig, GLib, libdbus, wayland-protocols, HarfBuzz, pkgconf | all | `mise.toml` (`pipx:meson`) | Ubuntu's Meson would serve Linux alone, at another version. For approval |
| pkgconf | 3.0.11 | <https://github.com/pkgconf/pkgconf> | ISC | FFmpeg's configure, QtPdf's gn (`dbus-1`), Qt's and ECM's package lookups | macOS, Windows | `[[tool]]`, built from source | Linux uses apt's `pkg-config` (pkgconf 1.8.1). For approval |
| NASM | 3.02 | <https://www.nasm.us/> | BSD-2-Clause | The x86 assembly of FFmpeg, dav1d and libjpeg-turbo | Windows x64, Linux x64 | Windows x64: `[[tool]]` (the official archive); Linux x64: `[[apt]]` `nasm` (2.16.01) | Building without assembly makes decoding several times slower. For approval |
| gperf | 3.3 | <https://www.gnu.org/software/gperf/> | GPL-3.0-or-later | KCodecs, fontconfig | Linux | `[[apt]]` `gperf` (3.1) | For approval |
| Bison | 3.8.2 | <https://www.gnu.org/software/bison/> | GPL-3.0-or-later | Solid's predicate parser, libxkbcommon | Linux | `[[apt]]` `bison` | For approval |
| flex | 2.7.18, 2026-12-09 (under three days) | <https://github.com/westes/flex> | BSD-3-Clause-flex | Solid | Linux | `[[apt]]` `flex` (2.6.4) | For approval |
| gettext's `msgfmt` and `msgmerge` | 0.21 (Linux), 1.0 (macOS, Windows) | <https://www.gnu.org/software/gettext/> | GPL-3.0-or-later | KDE's i18n macros in every project that finds KF6I18n, and KDE's catalogues | all | Linux: `[[apt]]` `gettext`; macOS: the base layer's gettext build; Windows: as the developer decides | Windows awaits the developer's decision |
| zstd, the program | 1.6.0 (macOS); 1.5.5 (Linux) | <https://github.com/facebook/zstd> | BSD-3-Clause OR GPL-2.0-only | Unpacking LLVM's `.tar.zst` archives, which need `--long=30` or more | macOS, Linux | Linux: `[[apt]]` `zstd`; macOS: `[[tool]]`, built from the zstd release with Xcode's clang before the toolchain exists | The runner image's own zstd is not pinned. For approval |
| OpenPGP verifier | — | — | — | Checking each LLVM archive's `.sig` against the pinned release keys (§5.1) | — | — | **Awaiting the developer's decision.** Recommended: `gpgv` (`[[apt]]`, 2.4.4) in a Linux job that checks every LLVM file once; each platform then checks the sha256. Alternatives in the questions file |
| gh | 2.106.1, 2026-12-04 | <https://github.com/cli/cli> | MIT | `gh attestation verify`: LLVM's Sigstore bundles and the platform's own artefacts | all | `mise.toml` | For approval |
| oras | 1.4.0, 2026-11-17 | <https://github.com/oras-project/oras> | Apache-2.0 | Pushing and pulling the layers as OCI artefacts in GHCR (§5.7) | all | `mise.toml` | For approval |
| Rust | 1.100.1, 2026-11-27 | <https://www.rust-lang.org/> | MIT OR Apache-2.0 | The smoke program, the platform's own stable toolchain (§5.1) | all | `mise.toml` | For approval |
| MSYS2, with its `make`, `diffutils` and `perl` | base release 2026-11-20 | <https://www.msys2.org/> | GPL-2.0-or-later and others, per package | FFmpeg's `configure` and `make` with MSVC (SPIKES.md, item 3); Perl runs gas-preprocessor | Windows | `[[tool]]`: the dated base archive, and each package file by URL and sha256 | On Windows arm64 its programs are x64 and run under Windows' emulation; awaiting the developer's decision |
| gas-preprocessor | commit `ac1836309c2e77023c228b7184485597286289d3`, 2026-04-01 | <https://github.com/FFmpeg/gas-preprocessor> | GPL-2.0-or-later | Translates FFmpeg's arm64 assembly for `armasm64` | Windows arm64 | `[[tool]]`, by commit | For approval |

Tools taken from the runner image, unpinned: Git for Windows' bash, `patch` and `tar` (the Windows
scripts and the patch set), Windows' own `tar.exe` (ECM's archive step, SPIKES.md item 1), and
macOS's `patch` and `tar`. Each is listed in the layer record. Perl is needed nowhere else: Qt 6
no longer runs it, and the release tarballs ship their `configure` scripts.

## Packages installed with apt in the Linux container

Ubuntu 24.04 in the pinned container, versions read with `apt-cache policy` on 2026-12-09 (arm64;
amd64 carries the same versions from the same source packages). Each becomes an `[[apt]]` entry
with its exact version and the jobs that install it. How the versions are kept installable
awaits the developer's decision (the questions file).

| Package | Version | Jobs | Why |
| --- | --- | --- | --- |
| `ca-certificates` | 20261130ubuntu0.24.04.1 | all | HTTPS downloads |
| `curl` | 8.5.0-2ubuntu10.16 | all | Downloads |
| `xz-utils` | 5.6.1+really5.4.5-1ubuntu0.4 | all | `.tar.xz` sources |
| `zstd` | 1.5.5+dfsg2-2ubuntu0.1 | toolchain | LLVM's archives |
| `tar` | 1.35+dfsg-3ubuntu0.4 | all | Sources and packing |
| `patch` | 2.7.6-7build3 | kde, qt, qtpdf | The patch set |
| `make` | 4.3-4.1build2 | base, media | Autotools and FFmpeg builds |
| `pkg-config` | 1.8.1-2build1 | base, media, qt, qtpdf, kde | Package lookups |
| `libc6-dev` | 2.39-0ubuntu8.13 | all builds | glibc's headers and start files |
| `libgcc-13-dev` | 13.3.0-6ubuntu2~24.04.1 | all builds | The start files clang finds through the GCC installation |
| `linux-libc-dev` | 6.8.0-155.155 | base, media, qt | Kernel headers: V4L2 for the camera, DRM formats |
| `nasm` | 2.16.01-1build1 | base, media (x64) | x86 assembly |
| `gperf` | 3.1-1build1 | base, kde | fontconfig, KCodecs |
| `bison` | 2:3.8.2+dfsg-1ubuntu0.24.04.1 | base, kde | libxkbcommon, Solid |
| `flex` | 2.6.4-8.2build1 | kde | Solid |
| `gettext` | 0.21-14ubuntu2 | kde, qt | `msgfmt`, `msgmerge` |
| `gpgv` | 2.4.4-2ubuntu17.6 | toolchain | LLVM's signatures, if chosen |
| `libegl-dev`, `libgl-dev`, `libgles-dev` | 1.7.0-1build1 | qt, qtpdf, kde | Shared graphics libraries |
| `libwayland-dev`, `libwayland-bin` | 1.22.0-2.1build1 | qt, kde | Shared Wayland libraries and `wayland-scanner` |
| `libssl-dev` | 3.0.13-0ubuntu3.18 | qt | Headers for OpenSSL loaded at run time |
| `libdrm-dev` | 2.4.125-1ubuntu0.1~24.04.2 | media, qt | DRM formats; the library itself only with VAAPI |
| `libva-dev` | 2.20.0-2ubuntu0.2 | media, qt | Only with VAAPI |
| `libpulse-dev` | 1:16.1+dfsg1-2ubuntu10.1 | qt | Only with PulseAudio |
| `libpipewire-0.3-dev` | 1.0.5-1ubuntu3.3 | qt | Only with PipeWire (headers; Qt loads the library at run time) |
| `libmount-dev`, `libdbus-1-dev`, `libcups2-dev`, `libcanberra-dev` | 2.39.3-9ubuntu6.7; 1.14.10-4ubuntu4.2; 2.4.7-1.2ubuntu7.14; 0.30-10ubuntu10 | kde, qt | Only if the developer chooses the system's library over a static one |

Test packages, installed by the `smoke` job only:

| Package | Version | Why |
| --- | --- | --- |
| `weston` | 13.0.0-4build3 | Headless Wayland compositor without `xdg-decoration` (§5.8) |
| `sway` | 1.9-1build2 | Headless wlroots compositor with `xdg-decoration` (§5.8) |
| `dbus-daemon` | 1.14.10-4ubuntu4.2 | The private session bus of the desktop checks |
| `python3-dbusmock` | 0.31.1-1 | The mock portal (colour scheme, file dialog) |
| `fonts-dejavu-core` | 2.37-8 | A font in the system font directory, for the fontconfig check |
| `libegl1`, `libgl1` | 1.7.0-1build1 | Run time of the shared graphics libraries |
| `libegl-mesa0`, `libgl1-mesa-dri` | 25.2.8-0ubuntu0.24.04.5 | A driver behind libglvnd under the headless compositors |
| `libwayland-client0`, `libwayland-cursor0`, `libwayland-egl1` | 1.22.0-2.1build1 | Run time of the shared Wayland libraries |
| `libssl3t64` | 3.0.13-0ubuntu3.18 | OpenSSL that Qt loads at run time |
| `libva2`, `libva-drm2`, `libdrm2` | 2.20.0-2ubuntu0.2; 2.4.125-1ubuntu0.1~24.04.2 | Only with VAAPI |
| `libpulse0` or `libpipewire-0.3-0t64` | 1:16.1+dfsg1-2ubuntu10.1; 1.0.5-1ubuntu3.3 | As the audio back end chosen |

## Test tools

| Tool | Version judged | Upstream | Licence | Why | Pinned in | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- |
| weston, sway, python-dbusmock, dbus-daemon | as in the table above | <https://gitlab.freedesktop.org/wayland/weston>, <https://github.com/swaywm/sway>, <https://github.com/martinpitt/python-dbusmock>, <https://gitlab.freedesktop.org/dbus/dbus> | MIT; MIT; LGPL-3.0-or-later; AFL-2.1 OR GPL-2.0-or-later | The Linux desktop checks of the smoke test (§5.8) | `[[apt]]` | For approval |
| CycloneDX 1.7 JSON schema, with the SPDX licence and JSF schemas it refers to | 1.7 (specification release 1.7.2) | <https://cyclonedx.org/schema/bom-1.7.schema.json> | Apache-2.0 | Validating the CycloneDX SBOM (§5.7) | `[[schema]]` | For approval |
| SPDX 3.0.1 JSON schema and JSON-LD context | 3.0.1 | <https://spdx.org/schema/3.0.1/spdx-json-schema.json> | Community-Spec-1.0 | Validating the SPDX SBOM (§5.7) | `[[schema]]` | For approval |
| SBOM schema validator | — | — | — | Running both schemas in `bun test` (Task 22) | — | **Awaiting the developer's decision.** Recommended: Ajv 8.20.0 with ajv-formats 3.0.1 (MIT), development dependencies of the scripts. Alternatives in the questions file |

## The smoke program's crates

Pinned in `smoke/Cargo.lock` (Task 20).

| Crate | Version judged | Upstream | Licence | Why | Status |
| --- | --- | --- | --- | --- | --- |
| `cxx` | 1.0.205, 2026-10-11 | <https://github.com/dtolnay/cxx> | MIT OR Apache-2.0 | The C++ bridge under CXX-Qt | For approval |
| `cxx-qt`, `cxx-qt-lib`, `cxx-qt-build` | 0.10.0, 2026-08-24, on crates.io; zganda pins git revision `2e0365c0a18e216b408c484d7a8d80360ddce839` (2026-11-17) | <https://github.com/KDAB/cxx-qt> | MIT OR Apache-2.0 | The smoke program is built the way zganda is (§5.8) | **Awaiting the developer's decision.** Recommended: zganda's git revision. Alternative: the crates.io release |

## How a later task records what it adds

A component, tool or package found after this approval goes to the developer on its own (§5.9),
then gets a row here in the same form, with its status, before its pin is written.
