# Dependencies

Every component the platform builds or fetches, every tool its builds and tests run, and every
action its workflows use. A component that is not listed here is not built. The design
([`superpowers/specs/2026-12-09-zganda-platform-design.md`](superpowers/specs/2026-12-09-zganda-platform-design.md),
§5.4 and §5.9) names what the platform contains; this register completes it from each module's
configure summary and from the spikes ([`SPIKES.md`](SPIKES.md)).

zganda's rule 3 governs adoption here too: an established library before code of our own, and no
component, tool or package without the developer's approval. The pin table under `pins/` is the
one place a version is written; this file says what is pinned and why, and the pin says at which
version.

## How to read the register

- **Version judged** is the current upstream release, read from the project's own release page, tag
  list or download directory on 2026-12-09, with its release date where upstream publishes one. Qt
  6.12.1, KDE Frameworks 6.32.0, Qt WebEngine 6.140.0, LLVM 23.1.5 and FFmpeg 9.0.3 are the versions
  the spikes built. On 2026-12-19 the rows of the pins moved that day were judged again at their new
  versions: the KDE Frameworks at 6.33.0, libjpeg-turbo, PCRE2, MSYS2, the Build Tools, FFmpeg, Qt
  WebEngine, the smoke program's `cxx`, `jdx/mise-action`, `actions/create-github-app-token`,
  `renovatebot/github-action` and the Renovate image. Every pin takes the latest release, and
  Renovate moves it as soon as a new release appears, with no waiting period, for Bun's packages as
  for the pins. LLVM moves as soon as a release has every file the toolchain layer downloads:
  Renovate reads LLVM's releases through the `llvm-releases` datasource of `renovate.json`, which
  keeps only a release that publishes the four archives of `pins/toolchain.toml` (the two Windows
  platforms', macOS's and the Linux arm64 archive the checks host reads `llvm-readobj` from), each
  beside its OpenPGP signature (`.sig`) and its Sigstore bundle (`.jsonl`), which `verify-llvm` and
  the toolchain jobs check. When the newest release lacks one, Renovate takes the newest release
  above the pin that has them all, and a file LLVM uploads later is seen at the next Renovate run.
  LLVM stays at 23.1.5 until then, since 23.1.6 to 23.1.8 publish no macOS arm64 archive, 23.1.8 no
  Windows x64 archive either, and 23.1.6 and 23.1.8 no signature for each archive.
- **Pins read from a listing without release dates** are moved in the same way, as soon as a new
  version appears in the listing Renovate reads: bzip2, gettext and
  libiconv from their download directories, MSYS2's base archive and its packages from
  repo.msys2.org, gas-preprocessor, pinned by commit, the Visual Studio Build Tools release from
  microsoft/winget-pkgs, and Xcode from the macOS runner image's toolset file in
  actions/runner-images. kirigami-app-components, pinned by commit, is moved once a week instead.
- **Licence** is the SPDX expression of what the platform ships from the component, read from its
  licence files. The pin's `license` records the expression for the exact tarball; an entry
  whose files carry several licences names the main ones.
- **Layer** is one of the layers of the design's §5.6: `toolchain`, `base`, `icu`, `media`,
  `qt-tools-base`, `qt-tools-rest`, `qt-base`, `qt-declarative`, `qt-rest`, `qtpdf`, `kde`, `fonts`.
- **Platforms**: `all` is the three platforms; `macOS` and `Windows` name every
  platform of a system; `Windows x64` and the like name one.
- **Status** is one of:
  - **approved:** the developer approved the entry, which involved no choice, with the rest of
    the list;
  - **decided:** the entry involved a choice; the developer's decision is stated, and the
    alternatives that lost are in the row.

  Each carries its date. Every entry below was approved or decided on 2026-12-10.

Everything is linked statically unless "Shared system libraries" lists it. Each component is
configured for what zganda needs; the options themselves belong to the pin table (Tasks 12 to 19),
not here.

## Shipped components

### Toolchain

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LLVM release build: clang, lld, llvm-ar, llvm-nm, llvm-ranlib, llvm-objcopy, llvm-readobj, llvm-strip, llvm-symbolizer, compiler-rt | 23.1.5 | <https://github.com/llvm/llvm-project/releases> | Apache-2.0 WITH LLVM-exception | toolchain | The compiler and linker of every C and C++ build on macOS, at the LLVM major rustc 1.100.1 uses, for cross-language ThinLTO (§5.1). On Windows only `llvm-readobj` and `llvm-nm`, for the checks | all (Windows: two tools) | Xcode's AppleClang or the runner's Clang cannot optimise across into Rust (§3). Approved 2026-12-10 |

macOS uses the system's libc++, and Windows MSVC's library (§5.1). Xcode, an environment pin and
not a component, provides the macOS SDK and the linker.

### Base libraries

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| zlib | 1.4, 2026-11-05 | <https://github.com/madler/zlib> | Zlib | base | qtbase (`system_zlib`), FreeType, libpng, KArchive, FFmpeg, libtiff | all | Qt's bundled copy: a second zlib for everything outside Qt. Approved 2026-12-10 |
| zstd | 1.6.0, 2026-11-23 | <https://github.com/facebook/zstd> | BSD-3-Clause OR GPL-2.0-only | base | qtbase (`zstd`: rcc's compressed resources and Qt Network's content decoding), libtiff, KArchive | all | Approved 2026-12-10 |
| xz (liblzma) | 5.8.5, 2026-12-03 | <https://github.com/tukaani-project/xz> | 0BSD | base | libtiff's LZMA codec, FFmpeg's TIFF decoder | all | Approved 2026-12-10 |
| bzip2 | 1.0.8 | <https://sourceware.org/bzip2/> | bzip2-1.0.6 | base | FreeType (`.pcf.bz2` fonts), FFmpeg's demuxers | all | Approved 2026-12-10 |
| Brotli | 1.2.1, 2026-10-21 | <https://github.com/google/brotli> | MIT | base | FreeType (WOFF2 fonts), qtbase (`brotli`: Qt Network's content decoding), libjxl | all | Approved 2026-12-10 |
| libpng | 1.6.59 | <http://www.libpng.org/pub/png/libpng.html> | libpng-2.0 | base | qtbase (`system_png`), FreeType's colour glyphs, KImageFormats | all | Qt's bundled copy, as for zlib. Approved 2026-12-10 |
| libjpeg-turbo | 3.2.2, 2026-12-17 | <https://github.com/libjpeg-turbo/libjpeg-turbo> | IJG AND BSD-3-Clause AND Zlib | base | qtbase (`system_jpeg`), libtiff, libheif | all | Qt's bundled copy. Approved 2026-12-10 |
| FreeType | 2.15.0 | <https://freetype.org/> | FTL OR GPL-2.0-or-later | base | qtbase (`system_freetype`): Qt's fallback font engine | all | Qt's bundled copy. Approved 2026-12-10 |
| HarfBuzz | 15.2.0, 2026-11-19 | <https://github.com/harfbuzz/harfbuzz> | MIT-Modern-Variant | base | qtbase (`system_harfbuzz`): text shaping for every script (rule 21) | all | Qt's bundled copy. Approved 2026-12-10 |
| PCRE2 | 10.50, 2026-12-15 | <https://github.com/PCRE2Project/pcre2> | BSD-3-Clause WITH PCRE2-exception | base | qtbase (`system_pcre2`): `QRegularExpression` | all | Qt's bundled copy. Approved 2026-12-10 |
| GNU gettext: libintl and the tools `msgfmt`, `msgmerge`, `xgettext`, `msgen` and `msgfilter` | 1.0, 2026-01-28 | <https://www.gnu.org/software/gettext/> | LGPL-2.1-or-later (libintl); GPL-3.0-or-later (the tools, build only) | base | KI18n's catalogue loading (libintl, §5.4); KDE's i18n macros run the tools for every project that finds KF6I18n (SPIKES.md, item 1) | macOS, Windows | macOS: the whole release built from source with the platform's LLVM, approved 2026-12-10. **Windows, decided 2026-12-10:** libintl alone, from the release's `gettext-runtime` directory, built with MSVC by the platform's own recipe through MSYS2, and patched to link no DLL version resource into the static library; the tools come from MSYS2's own gettext (see MSYS2 below), at build time only, never packed. Lost: the tools built with MSVC (Autoconf 2.72 tests that fail under MSVC, an internal compiler error under link-time code generation, and no ARM64 resource compiler); vcpkg's `gettext[tools]` at a pinned vcpkg commit (the spike's route). **Decided 2027-01-02:** the macOS variants keep `xgettext`, `msgen` and `msgfilter` too, with which a consumer makes a template and a test catalogue from its sources; on Windows they come from MSYS2, where nothing needs them yet |
| GNU libiconv | 1.19.1 | <https://www.gnu.org/software/libiconv/> | LGPL-2.1-or-later | base | gettext needs an iconv on Windows, which has none; macOS has one in its C library | Windows | **Decided 2026-12-10** with gettext on Windows |

### ICU

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ICU | 79.1, 2026-10-22 | <https://github.com/unicode-org/icu> | Unicode-3.0 | icu | qtbase (`icu`): `QCollator`, `QLocale`, text boundaries and the legacy character sets of `QStringConverter`, which mail needs. Full data, every locale (rule 21) | all | A filtered data file would be smaller, at the cost of languages. Approved 2026-12-10 |

### Media: image codecs and FFmpeg

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| libwebp | 1.6.0 | <https://chromium.googlesource.com/webm/libwebp> | BSD-3-Clause | media | qtimageformats' WebP plugin (`system_webp`); libtiff's WebP codec | all | Qt's bundled copy. Approved 2026-12-10 |
| libtiff | 4.7.2, 2026-07-03 | <https://gitlab.com/libtiff/libtiff> | libtiff | media | qtimageformats' TIFF plugin (`system_tiff`): scanned documents and faxes sent as attachments; KImageFormats' further formats. With zlib, libjpeg-turbo, zstd, liblzma and libwebp; no JBIG (GPL) and no LERC | all | **Decided 2026-12-10:** built. Lost: no TIFF |
| dav1d | 1.5.5, 2026-11-17 | <https://code.videolan.org/videolan/dav1d> | BSD-2-Clause | media | The AV1 decoder of libavif, libheif and FFmpeg (`--enable-libdav1d`) | all | libaom and libgav1, slower decoders. Approved 2026-12-10 |
| libavif | 1.4.2, 2026-05-26 | <https://github.com/AOMediaCodec/libavif> | BSD-2-Clause | media | KImageFormats' AVIF plugin (§5.4), decoding through dav1d only | all | Approved 2026-12-10 |
| libde265 | 1.1.3, 2026-09-14 | <https://github.com/strukturag/libde265> | LGPL-3.0-or-later | media | libheif's HEVC decoder: HEIC photos from phones | all | Approved 2026-12-10 |
| libheif | 1.23.7, 2026-10-26 | <https://github.com/strukturag/libheif> | LGPL-3.0-or-later | media | KImageFormats' HEIF plugin (§5.4; `KIMAGEFORMATS_HEIF`, off upstream by default), decoding only, with libde265, dav1d and libjpeg-turbo built in | all | Approved 2026-12-10 |
| Highway | 1.4.0, 2026-04-23 | <https://github.com/google/highway> | Apache-2.0 OR BSD-3-Clause | media | libjxl's SIMD layer | all | Approved 2026-12-10 |
| Little CMS (lcms2) | 2.20, 2026-10-31 | <https://github.com/mm2/Little-CMS> | MIT | media | libjxl's and LibRaw's colour management (§5.4) | all | libjxl's bundled skcms, which the design did not choose. Approved 2026-12-10 |
| libjxl | 0.13.0, 2026-11-11 | <https://github.com/libjxl/libjxl> | BSD-3-Clause | media | KImageFormats' JPEG XL plugin (§5.4), with its threads and CMS libraries | all | Approved 2026-12-10 |
| FFmpeg, decode only, LGPL parts only | 9.1, 2026-11-20 (Qt Multimedia 6.12.1's documentation names 9.0.2) | <https://ffmpeg.org/> | LGPL-2.1-or-later | media | Qt Multimedia's FFmpeg back end on every platform: audio and video attachments and the camera (§5.4). Hardware decoding through VideoToolbox, D3D11VA and DXVA2; AV1 through dav1d | all | **Decided 2026-12-11:** an allowlist after `--disable-everything`, kept as lists in the pin and enforced by the media check, which refuses any other decoder or demuxer. Video decoders: H.264, HEVC, VVC, VP8, VP9, AV1 (dav1d, and FFmpeg's own decoder only because the hardware decoders select it), the MPEG-1, MPEG-2 and MPEG-4 families, H.263, MJPEG, the Windows Media and RealVideo families, ProRes, Theora (with the VP3 decoder it is built on), DV, Flash video, VP6, and the QuickTime, Video for Windows and Indeo codecs, and the intermediate and lossless codecs DNxHD, CineForm, FFV1, HuffYUV, Ut Video, MagicYUV, Lagarith, v210 and raw video. Audio decoders: AAC, MP1 to MP3, Opus, Vorbis, FLAC, ALAC, the PCM formats but SGA, VIDC, LXF and `s24daud`, AMR, AC-3, E-AC-3, DTS, TrueHD and MLP, the Windows Media audio family, the common ADPCM variants, the telephone codecs (G.722, G.723.1, G.726, G.729, GSM, iLBC, Speex, QCELP), and the RealAudio, QDesign, MACE, ATRAC3 and Nellymoser codecs. Demuxers: MP4 and QuickTime, Matroska and WebM, Ogg, WAV and Wave64, AIFF, CAF, AVI, ASF, MPEG-TS and MPEG-PS, MXF, FLV, RealMedia, MP3, AAC and LATM, FLAC, AMR, Sun AU, DV, and the raw elementary streams of the codecs above. Parsers for those codecs; bitstream filters only as the decoders select them; the `file` protocol only. The hardware decoders of the listed codecs. Left out: WavPack, APE, TTA, TAK, Shorten, ATRAC1, ATRAC3plus and ATRAC9, FFmpeg's own GIF, APNG and WebP decoders (images go through Qt's plugins), screen capture and game codecs, the PCM formats of SGA, VIDC, LXF and `s24daud`, subtitles, and every other component. Lost: every LGPL decoder, demuxer and parser (`--enable-decoders`). **Decided 2026-12-10:** `--enable-libdav1d` on. Lost: no software AV1 |
| OpenJPEG | 2.5.4, 2025-09-20 | <https://github.com/uclouvain/openjpeg> | BSD-2-Clause | media | KImageFormats' JPEG 2000 plugin (`KIMAGEFORMATS_JP2`) | all | **Decided 2026-12-10:** built (KImageFormats' further formats). Lost: only the design's three formats |
| Imath | 3.2.3, 2026-08-20 | <https://github.com/AcademySoftwareFoundation/Imath> | BSD-3-Clause | media | OpenEXR's maths types | all | **Decided 2026-12-10** with OpenEXR |
| libdeflate | 1.27, 2026-12-01 | <https://github.com/ebiggers/libdeflate> | MIT | media | OpenEXR's ZIP compression; OpenEXR would download it during configure otherwise | all | **Decided 2026-12-10** with OpenEXR |
| OpenJPH | 0.33.0, 2026-11-01 | <https://github.com/aous72/OpenJPH> | BSD-2-Clause | media | OpenEXR's HTJ2K compression (OpenEXR 3.5 requires 0.32 or later); OpenEXR would download it during configure otherwise | all | **Decided 2026-12-10** with OpenEXR |
| OpenEXR | 3.5.5, 2026-11-23 | <https://github.com/AcademySoftwareFoundation/openexr> | BSD-3-Clause | media | KImageFormats' EXR plugin; its tools and examples off | all | **Decided 2026-12-10:** built (KImageFormats' further formats) |
| LibRaw | 0.22.3, 2026-10-26 | <https://github.com/LibRaw/LibRaw> | LGPL-2.1-only OR CDDL-1.0 | media | KImageFormats' camera raw plugin, with zlib, libjpeg-turbo and lcms2; no OpenMP, no Jasper | all | **Decided 2026-12-10:** built (KImageFormats' further formats) |

KImageFormats also builds its formats that need no library (DDS, PSD, XCF and the like). JPEG XR
stays off, as upstream keeps it for known crashes.

### Qt

Qt's modules come from <https://download.qt.io/official_releases/qt/6.12/6.12.1/submodules/>, all at
6.12.1, licensed LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only (each module's own third-party code
under its own licence).

| Component | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- |
| qtbase | qt-tools-base, qt-base | Core, GUI, Widgets, Network, Print Support, Concurrent, Xml; the platform plugins (cocoa, windows, offscreen). Without X11/xcb, SQL, Vulkan, GTK, libproxy, GSSAPI, libudev, journald and OpenSSL. Its bundled double-conversion, md4c, BLAKE2, TinyCBOR and forkfd stay bundled | all | Approved 2026-12-10 |
| qtshadertools | qt-tools-base, qt-base | `qsb`, the shader compiler Qt Quick's build runs; its bundled glslang and SPIRV-Cross | all | Approved 2026-12-10 |
| qtdeclarative | qt-tools-rest, qt-declarative | QML, Qt Quick, Quick Controls, Quick Test, the QML tools; `qml_network` and `qml_debug` off | all | Approved 2026-12-10 |
| qtsvg | qt-rest | SVG icons (Breeze) and images | all | Approved 2026-12-10 |
| qtimageformats | qt-rest | WebP and TIFF plugins against the platform's libraries; ICNS, TGA and WBMP | all | Approved 2026-12-10 |
| qtmultimedia | qt-rest | Playback and camera through FFmpeg (§5.4); spatial audio and Quick 3D off; GStreamer off | all | Approved 2026-12-10 |
| qtspeech | qt-rest | Qt TextToSpeech: AVSpeechSynthesizer on macOS, WinRT and SAPI on Windows (SAPI needs MSVC's ATL); flite off | all | Approved 2026-12-10 |
| qttranslations | qt-rest | Qt's own catalogues in every language (§5.4) | all | Approved 2026-12-10 |
| qttools, the translation tools only (`lrelease`, `lupdate`, `lconvert`) | qt-tools-rest | Build tools: qttranslations and KDE's catalogues. Designer, Assistant, qdoc and lupdate's Clang parser are off. Licence of the tools: GPL-3.0-only WITH Qt-GPL-exception-1.0 | all | Approved 2026-12-10 |
| QtPdf, from Qt WebEngine's source | qtpdf | PDF attachments (`Qt6::Pdf`, `Qt6::PdfQuick`). Qt WebEngine 6.140.1 (Chromium 140, with security fixes to Chromium 158), its own version line, from <https://download.qt.io/official_releases/qtwebengine/6.140/6.140.1/src/>; WebEngine itself and the PDF widgets off. Licence: LGPL-3.0-only OR GPL-2.0-only OR GPL-3.0-only, with PDFium's and Chromium's third-party code (BSD-3-Clause, Apache-2.0 and others) | all | **Decided 2026-12-10:** Chromium's bundled third-party libraries on every platform (every `webengine_system_*` feature off). **Decided 2026-12-20:** on macOS, libjpeg is the base layer's libjpeg-turbo (`webengine_system_libjpeg` on, with patch 0008 and pkg-config turned on for the build): Qt Gui links that library too, and Chromium's copy defines the same public functions with a different SIMD dispatch, so a static program linking both ran some functions of each. Windows keeps Chromium's copy, since Qt WebEngine offers the feature only on Unix. **Decided 2026-12-21:** on every platform, pdfium uses the libjpeg Qt Gui links through Qt's `webengine_qt_libjpeg` (gn's `use_qt_libjpeg`), which patch 0008 now offers with the system's libjpeg; Chromium builds no copy, and pkg-config stays off. It replaces the macOS-only `webengine_system_libjpeg` route decided 2026-12-20, after the Windows links failed with duplicate symbols (LNK2005) between Qt6Pdf and the prefix's `jpeg.lib`. **Decided 2026-12-21:** on every platform, pdfium also uses the FreeType Qt Gui links, through Qt's `webengine_qt_freetype` (gn's `use_qt_freetype`), which patch 0008 now offers with the system's FreeType: Chromium's FreeType 2.13.3 silently took the place of the base layer's 2.15.0 in a static program, and brought Chromium's libpng, which clashed with the base layer's (LNK2005 on Windows). pdfium keeps its own lcms2 and OpenJPEG, with pdfium's security patches, in place of the media layer's; the register of accepted gaps records it. pdfium allocates with `malloc`, not PartitionAlloc (patch 0009), on every platform, since image code may run those copies before QtPdf has started pdfium. Lost: the platform's libraries where QtPdf accepts them |

### KDE

The libraries the interface needs directly (Kirigami, Kirigami Addons, KI18n, KCoreAddons, KConfig,
KIconThemes, qqc2-desktop-style, the Breeze style, Sonnet, KImageFormats), the ones the design adds
(§5.4, §5.5), and what those require on each platform, read from their `find_package` calls. Of
zganda's 31, KConfigWidgets, KXmlGui and KCMUtils are left out: nothing kept requires them.
Frameworks come from <https://download.kde.org/stable/frameworks/6.33/>, Plasma's from
<https://download.kde.org/stable/plasma/6.8.4/>. Licences are per file under REUSE; the main
expressions are given, and each package's pin records the expression of its tarball.

| Component | Version judged | Licence (main) | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- |
| Extra CMake Modules | 6.33.0 | BSD-3-Clause | Build: every KDE package's CMake modules | all | Approved 2026-12-10 |
| KConfig, KCoreAddons, KGuiAddons, KI18n, KColorScheme, KArchive, KWidgetsAddons, KIconThemes, KCrash, Sonnet, Kirigami, qqc2-desktop-style, KWindowSystem | 6.33.0 | LGPL-2.0-or-later AND LGPL-2.1-or-later | The interface's components and what they require, as in zganda's `docs/DEPENDENCIES.md`; KIconThemes' `KIconEnginePlugin` ported to a static plugin | all | Approved 2026-12-10 |
| Breeze Icons | 6.33.0 | LGPL-3.0-or-later | The icon theme, built into the binary as a resource library (`WITH_ICONS_LIBRARY`, §5.5) so that no icon is missing on a desktop without it | all | Icons installed as files, found only where the desktop has them. Approved 2026-12-10 |
| Kirigami Addons | 1.16.2 | LGPL-2.0-or-later | Components Kirigami lacks | all | Approved 2026-12-10 |
| KItemModels | 6.33.0 | LGPL-2.0-or-later | Kirigami Addons' shortcuts editor, tree delegate and tree decoration, and kirigami-app-components' list of actions and shortcuts editor, import its QML module, and do not load without it | all | Leaving those types unusable on macOS and Windows, or patching Kirigami Addons. Approved 2027-01-02 |
| kirigami-app-components | commit `f5fc86e86c3ae30dc94e13f6f5c6470d10d9a8d0`, 2027-01-01 | LGPL-2.0-or-later AND LGPL-2.1-or-later AND (LGPL-2.1-only OR LGPL-3.0-only) | Actions declared in QML, a searchable list of them, an editor of their shortcuts and a settings view | all | **Decided 2027-01-02:** its main branch is followed, once a week, until its releases settle. Lost: release 1.1.1 with five backported fixes, without which Enter runs no action in the list and a second window runs the first one's |
| Breeze | 6.8.4 | GPL-2.0-or-later | The `QStyle` the desktop style paints with, built as a static plugin; KCMUtils made optional by the patch set | all | Approved 2026-12-10 |
| KNotifications | 6.33.0 | LGPL-2.0-or-later AND LGPL-2.1-or-later | Notifications with actions (§5.5): SnoreToast on Windows, the system's on macOS | all | Approved 2026-12-10 |
| KStatusNotifierItem | 6.33.0 | LGPL-2.0-or-later | The tray or menu-bar icon (§5.5); `WITHOUT_X11` | all | Approved 2026-12-10 |
| KImageFormats | 6.33.0 | LGPL-2.1-or-later | AVIF, HEIF and JPEG XL images (§5.4), JPEG 2000, OpenEXR and camera raw, and the formats that need no library | all | **Decided 2026-12-10:** the further formats JPEG 2000, OpenEXR and camera raw added. Lost: only the design's three |
| SnoreToast | 0.9.3 | LGPL-3.0-only | KNotifications' Windows toast back end; without it KNotifications falls back to D-Bus and Canberra, which Windows lacks. It is a separate program that KNotifications starts, so zganda will ship it beside its executable | Windows | Approved 2026-12-10 |

**Patches.** The KDE layer carries 27 patches: the static-build ports of SPIKES.md (item 1), among
them the static-plugin ports of Breeze's style, the desktop style's plugins and KIconThemes' icon
engine. Four come from vcpkg at commit `c0706c6ec04ffaa774f72da8d661935ae65848b3`, under vcpkg's MIT
licence, kept with their notice: `kirigami/fix-static-dependencies.patch`,
`ki18n/fix-qml-dependencies.patch`, `kiconthemes/export-qml-modules.patch` and
`kcolorscheme/fix-static-dependencies.patch`; ki18n's is moved to the lines of the release it
patches. The rest are the platform's own, each under the licence of the files it changes: the file's
own where it has a header, its project's where it has none (`REUSE.toml` names each). Approved
2026-12-10.

### Data

| Component | Version judged | Upstream | Licence | Layer | Why | Platforms | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Noto fonts, every family but CJK and emoji | `noto-monthly-release-2026.12.01` | <https://github.com/notofonts/notofonts.github.io> | OFL-1.1 | fonts | The fallback that guarantees every script renders (§5.4) | all | Approved 2026-12-10 |
| Noto Sans CJK and Noto Serif CJK | Sans 2.004, Serif 2.003 | <https://github.com/notofonts/noto-cjk> | OFL-1.1 | fonts | As above, for Chinese, Japanese and Korean | all | Approved 2026-12-10 |
| Noto Color Emoji | `v2026-09-24-unicode18_0` | <https://github.com/googlefonts/noto-emoji> | OFL-1.1 | fonts | As above, for emoji | all | Approved 2026-12-10 |

## Processors the variants need

The `armv8.2-a` variant of Windows arm64 needs RCpc (`FEAT_LRCPC`) beyond the Armv8.2-A level
itself. Every processor Windows 11 on Arm supports has it. [`CONSUMING.md`](CONSUMING.md) says what
the variants' flags are.

## Shared system libraries

These stay shared, as spec §5.3 allows.

| Library | Why shared | Platforms | Status |
| --- | --- | --- | --- |
| Apple's frameworks; Windows' system DLLs and the Universal CRT | The operating system's own (§5.3, `WINDOWS_CRT`) | macOS, Windows | Approved 2026-12-10 |

## Tools

Build tools, apart from the repository's own (Bun, just, uv, REUSE, actionlint, zizmor, pinact,
betterleaks, jq, CMake 4.5.2 and Ninja 1.13.2, already in `mise.toml` and approved with Task 1).
"Pinned in" says where the version is written: `mise.toml` when mise provides the tool on all
three platforms, otherwise a `[[tool]]` entry in `pins/environment.toml`. MSVC is pinned through
the Build Tools release in `[msvc]` of `pins/environment.toml`.

| Tool | Version judged | Upstream | Licence | Used by | Platforms | Pinned in | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Python | 3.15.3, 2026-12-08 | <https://www.python.org/> | PSF-2.0 | QtPdf's build (3.8 or later), Meson, ICU's data build, unpacking the zip release files of the Noto CJK fonts (fonts layer, and the tests of `unpackSource`) | all | `mise.toml` (`python`, python-build-standalone, which has a Windows arm64 build) | Approved 2026-12-10 |
| Meson | 1.12.1, 2026-09-22 | <https://github.com/mesonbuild/meson> | Apache-2.0 | dav1d, Little CMS, HarfBuzz, pkgconf | all | `mise.toml` (`pipx:meson`) | Approved 2026-12-10; its use for Little CMS approved 2026-12-11 |
| pkgconf | 3.0.11 | <https://github.com/pkgconf/pkgconf> | ISC | FFmpeg's configure, Qt's and ECM's package lookups | all | `[[tool]]`, built from source | Approved 2026-12-10 |
| NASM | 3.02 | <https://www.nasm.us/> | BSD-2-Clause | The x86 assembly of FFmpeg, dav1d and libjpeg-turbo | Windows x64 | `[[tool]]` (the official archive) | Building without assembly makes decoding several times slower. Approved 2026-12-10 |
| gettext's `msgfmt` and `msgmerge` | 1.0 (macOS); MSYS2's, 0.22.5 in the base release 2026-12-16 (Windows) | <https://www.gnu.org/software/gettext/> | GPL-3.0-or-later | KDE's i18n macros in every project that finds KF6I18n, and KDE's catalogues | all | macOS: the base layer's gettext build; Windows: the `msys2` `[[tool]]`, whose base archive holds MSYS2's gettext as a dependency of its pacman, so the archive's sha256 pins it and Renovate moves it with the base's date; jobs find the programs through `MSGFMT` and `MSGMERGE` | Decided 2026-12-10 with gettext on Windows |
| zstd, the program | 1.6.0 (macOS) | <https://github.com/facebook/zstd> | BSD-3-Clause OR GPL-2.0-only | Unpacking LLVM's `.tar.zst` archives, which need `--long=30` or more | macOS | `[[tool]]`, built from the zstd release with Xcode's clang before the toolchain exists | The runner image's own zstd is not pinned. Approved 2026-12-10 |
| gpgv, the OpenPGP verifier | Ubuntu's | <https://gnupg.org/> | GPL-3.0-or-later | Checking each LLVM archive's `.sig` against the pinned release keys (§5.1) | The `ubuntu-26.04-arm` CI host, one job | Ubuntu's apt, in `tools.yml` | **Decided 2026-12-10:** `gpgv` in one job that checks every LLVM file once; each platform then checks the sha256. Lost: an OpenPGP verifier on every platform; Sigstore bundles alone |
| CycloneDX CLI | 0.33.1 | <https://github.com/CycloneDX/cyclonedx-cli> | Apache-2.0 | `cyclonedx validate`: the CycloneDX 1.7 SBOM against its schema (Task 22, §5.7) | all | `mise.toml` (`github:CycloneDX/cyclonedx-cli`; it publishes binaries for every system the repository runs on) | **Decided 2026-12-10**, with spdx3-validate. Lost: Ajv with ajv-formats as development dependencies of the scripts |
| spdx3-validate | 0.0.7 | <https://github.com/spdx/spdx3-validate> | MIT | Validating the SPDX 3.0.1 SBOM against its JSON schema and SHACL shapes (Task 22, §5.7) | all | `mise.toml` (`pipx:spdx3-validate`) | **Decided 2026-12-10**, with CycloneDX CLI. pipx pins only spdx3-validate itself: its Python dependencies (pyshacl, rdflib, jsonschema and theirs) resolve to their newest releases when mise installs it, and Renovate does not see them, so a validation that starts failing with no change here may come from one of them |
| gh | 2.106.1, 2026-12-04 | <https://github.com/cli/cli> | MIT | `gh attestation verify`: LLVM's Sigstore bundles and the platform's own artefacts | all | `mise.toml` | Approved 2026-12-10 |
| oras | 1.4.0, 2026-11-17 | <https://github.com/oras-project/oras> | Apache-2.0 | Pushing and pulling the layers as OCI artefacts in GHCR (§5.7) | all | `mise.toml` | Approved 2026-12-10 |
| Rust | 1.100.1, 2026-11-27 | <https://www.rust-lang.org/> | MIT OR Apache-2.0 | The smoke program, the platform's own stable toolchain (§5.1) | all | `mise.toml` | Approved 2026-12-10 |
| MSYS2, with its `make`, `diffutils` and `perl` | base release 2026-12-16 | <https://www.msys2.org/> | GPL-2.0-or-later and others, per package | FFmpeg's `configure` and `make` with MSVC (SPIKES.md, item 3), libintl's, libiconv's, ICU's and LibRaw's builds on Windows; Perl runs gas-preprocessor; the base's own gettext gives `msgfmt` and `msgmerge` to the layers with translations | Windows | `[[tool]]`: the dated base archive, and each package file by URL and sha256 | **Decided 2026-12-10:** on Windows arm64 its programs are x64 and run under Windows' emulation, accepted because they only run build scripts; every compiled object comes from the native MSVC. Its use for the ICU and LibRaw builds: approved 2026-12-11 |
| Visual Studio Build Tools: its MSVC toolset (`VC.Tools.x86.x64`; with `VC.Tools.ARM64` on arm64) | 18.13.2, 2026-12-17, with MSVC 19.52.37032 | <https://learn.microsoft.com/en-us/visualstudio/releases/2026/release-history> | Microsoft Visual Studio Build Tools licence, which allows building open-source projects | Every Windows build: the compiler, linker, librarian and MSVC's C++ library (§5.1) | Windows | `[msvc]`, by release, with the fixed-version bootstrapper's SHA-256 and the version `cl` prints; Renovate moves it through winget-pkgs | **Decided 2026-12-16:** pin the newest release, installed beside the runner's Visual Studio, so every Windows job of a run has one compiler; it replaces the runner's own MSVC, unpinned, decided 2026-12-09 |
| gas-preprocessor | commit `ac1836309c2e77023c228b7184485597286289d3`, 2026-04-01 | <https://github.com/FFmpeg/gas-preprocessor> | GPL-2.0-or-later | Translates FFmpeg's arm64 assembly for `armasm64` | Windows arm64 | `[[tool]]`, by commit | Approved 2026-12-10 |

Tools taken from the runner image, unpinned: Git for Windows' bash, `patch` and `tar` (the Windows
scripts and the patch set), Windows' own `tar.exe` (ECM's archive step, SPIKES.md item 1), and
macOS's `patch` and `tar`. Each is listed in the layer record. Perl is needed nowhere else: Qt 6
no longer runs it, and the release tarballs ship their `configure` scripts.

## Test tools

| Tool | Version judged | Upstream | Licence | Why | Pinned in | Alternatives; status |
| --- | --- | --- | --- | --- | --- | --- |
| CycloneDX 1.7 JSON schema, with the SPDX licence and JSF schemas it refers to | 1.7 (specification release 1.7.2) | <https://cyclonedx.org/schema/bom-1.7.schema.json> | Apache-2.0 | Validating the CycloneDX SBOM with CycloneDX CLI (§5.7) | CycloneDX CLI 0.33.1, which holds these schemas and reads no schema file, so none is fetched | Approved 2026-12-10 |
| SPDX 3.0.1 JSON schema, JSON-LD context and model (the SHACL shapes) | 3.0.1 | <https://spdx.org/schema/3.0.1/spdx-json-schema.json>, <https://spdx.org/rdf/3.0.1/spdx-context.jsonld>, <https://spdx.org/rdf/3.0.1/spdx-model.ttl> | Community-Spec-1.0 | Validating the SPDX SBOM with spdx3-validate (§5.7), which downloads all three each time it runs; `src/sbom/offline/sitecustomize.py` serves it the fetched copies | `[[schema]]` | Approved 2026-12-10; the model added with the validator's other two files |

## GitHub Actions

The actions the workflows use, each pinned by commit with its tag in a comment, and the Renovate
image, pinned by tag and digest in `renovate.yml`. Renovate's github-actions manager moves them
all, the image included.

| Action | Version judged | Licence | Why | Status |
| --- | --- | --- | --- | --- |
| `actions/checkout` | v7.0.1 | MIT | Every job that reads the repository | Approved 2026-12-09, with the repository's tools |
| `jdx/mise-action` | v5.6.2 | MIT | Installs mise and the tools `mise.toml` pins, in every job that runs them | Approved 2026-12-09, with the repository's tools |
| `actions/cache` | v6.1.0 | MIT | Keeps llvm-readobj, the binary-check fixtures and the SPDX schemas between runs of the checks, each by its pinned checksum | In use since 2026-12-10; GitHub's own action, not raised on its own |
| `actions/upload-artifact`, `actions/download-artifact` | v7.0.2, v8.0.2 | MIT | Hand each layer's archive and record from its job to the jobs above it, the smoke test and `publish.yml`'s push | In use since 2026-12-10; GitHub's own actions, not raised on their own |
| `actions/attest` | v4.2.2 | MIT | `publish.yml`'s provenance and SBOM attestations, CycloneDX and SPDX 3, in one action (OCI.md) | Approved 2026-12-16, replacing the two wrappers of provenance and SBOM |
| `actions/create-github-app-token` | v3.5.0 | MIT | The GitHub App token Renovate acts with, narrowed to this repository and the permissions it uses | Follows zganda's Renovate App, as the Renovate action does; 2026-12-17 |
| `renovatebot/github-action` | v48.0.3 | GPL-3.0-or-later, as its `package.json` declares | Runs Renovate self-hosted in `renovate.yml` | Approved 2026-12-17, pinned as zganda pins it |
| `ghcr.io/renovatebot/renovate` | 45.43.2 | AGPL-3.0-only | The Renovate the action runs, pinned so that the bot moves itself through a pull request | Approved 2026-12-17, with the action |

## The smoke program's crates

Pinned in `smoke/Cargo.lock` (Task 20). The smoke program takes each crate's latest release and
may run ahead of zganda's own pins; only the CXX-Qt revision is kept equal to zganda's.

| Crate | Version judged | Upstream | Licence | Why | Status |
| --- | --- | --- | --- | --- | --- |
| `cxx` | 1.0.206, 2026-12-10 | <https://github.com/dtolnay/cxx> | MIT OR Apache-2.0 | The C++ bridge under CXX-Qt | Approved 2026-12-10 |
| `cxx-qt`, `cxx-qt-lib`, `cxx-qt-build` | git revision `2e0365c0a18e216b408c484d7a8d80360ddce839` (2026-11-17), the one zganda pins | <https://github.com/KDAB/cxx-qt> | MIT OR Apache-2.0 | The smoke program is built the way zganda is (§5.8) | **Decided 2026-12-10:** zganda's git revision. Lost: the crates.io release 0.10.0 |
| `serde_json` | 1.0.157, the version `cxx-qt-build` already locks | <https://github.com/serde-rs/json> | MIT OR Apache-2.0 | The file-API reader (`smoke/fileapi`) parses CMake's JSON reply, as the spike's build script did (SPIKES.md, item 1). It adds no crate to `smoke/Cargo.lock`: `cxx-qt-build` depends on it | Approved 2026-12-16 as a direct dependency of `smoke-fileapi` |

## The scripts' packages

The npm packages the driver loads at run time, pinned in `package.json` and `bun.lock`. Their
resolved versions and integrity hashes are part of every layer's identity, because they write
the layer archives. The development packages (Oxlint, Oxfmt, tsrs, `@types/bun`) were approved
with Task 1 and change no build.

| Package | Version judged | Upstream | Licence | Why | Alternatives; status |
| --- | --- | --- | --- | --- | --- |
| tar-stream | 3.3.0, 2026-11-23 | <https://github.com/mafintosh/tar-stream> | MIT | Writes and reads the layer archives as streams, with every header field set by the driver, so that the same files give the same bytes (§5.6) | **Decided 2026-12-10:** tar-stream, replacing `Bun.Archive`. Bun 1.4.5's `Bun.Archive` stamps each entry with the current time, stores every mode as `0644`, writes `Bun.file()` entries empty, and holds the whole archive in memory. Lost: normalising `Bun.Archive`'s headers in our own code; the system `tar` |

tar-stream brings, at the versions `bun.lock` resolves: streamx, fast-fifo, b4a, text-decoder,
events-universal and teex (MIT or Apache-2.0, by the same authors), and bare-fs with bare-events,
bare-path, bare-stream, bare-url and bare-buffer (Apache-2.0), which serve the Bare runtime;
under Bun, Node's own `fs` and `events` are loaded instead.

## How a later task records what it adds

A component, tool or package found after this approval goes to the developer on its own (§5.9),
then gets a row here in the same form, with its status, before its pin is written.
