# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Imported targets for the static Qt plugins the KDE layer installs without a CMake package:
# KImageFormats' image format plugins, Sonnet's spelling back ends and fcitx5-qt's input method
# plugin. Each target, ZgandaPlatform::<name>, names the plugin's archive and the targets it links,
# and carries its plugin class in QT_PLUGIN_CLASS_NAME, as Qt's own plugin targets do. A program
# links the target and imports the plugin with Q_IMPORT_PLUGIN(<class>).
#
# Each line below gives the systems the plugin is built for, its name, its directory under the
# prefix, its class and the targets it links. The layer refuses to ship a build in which an archive
# named here for its system is missing.

include(CMakeFindDependencyMacro)

get_filename_component(_zganda_prefix "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)

# Defines one plugin's target when the plugin is built for this system: on every system for ALL,
# and otherwise where CMake's variable of that name, UNIX, LINUX, APPLE or WIN32, is true. A
# second find_package() in the same directory finds the target already defined.
function(_zganda_plugin systems name dir class)
  if(TARGET ZgandaPlatform::${name} OR (NOT systems STREQUAL "ALL" AND NOT ${systems}))
    return()
  endif()
  set(file "${CMAKE_STATIC_LIBRARY_PREFIX}${name}${CMAKE_STATIC_LIBRARY_SUFFIX}")
  add_library(ZgandaPlatform::${name} STATIC IMPORTED)
  set_target_properties(ZgandaPlatform::${name} PROPERTIES
    IMPORTED_LOCATION "${_zganda_prefix}/${dir}/${file}"
    INTERFACE_LINK_LIBRARIES "${ARGN}"
    QT_PLUGIN_CLASS_NAME "${class}")
endfunction()

# Finds pkg-config modules with the libraries their static linking needs, as the plugins were
# linked; PKG_CONFIG_ARGN is set only in this function's scope.
function(_zganda_pkg_config prefix)
  set(PKG_CONFIG_ARGN --static)
  pkg_check_modules(${prefix} REQUIRED QUIET IMPORTED_TARGET ${ARGN})
endfunction()

find_dependency(Qt6 COMPONENTS Gui)
find_dependency(KF6Archive)
find_dependency(KF6Sonnet)
find_dependency(libavif CONFIG)
find_dependency(OpenEXR CONFIG)
find_dependency(OpenJPEG CONFIG)
find_dependency(PkgConfig)
_zganda_pkg_config(ZgandaLibHeif libheif)
_zganda_pkg_config(ZgandaLibJXL libjxl libjxl_threads libjxl_cms)
_zganda_pkg_config(ZgandaLibRaw libraw)
if(UNIX)
  find_dependency(Qt6 COMPONENTS PrintSupport)
endif()
if(LINUX)
  find_dependency(hunspell CONFIG)
  find_dependency(Qt6 COMPONENTS DBus Widgets WaylandClient WaylandGlobalPrivate)
  find_dependency(Qt6GuiPrivate CONFIG)
  find_dependency(Qt6WaylandClientPrivate CONFIG)
  _zganda_pkg_config(ZgandaXkbCommon xkbcommon)
endif()

_zganda_plugin(ALL kimg_ani plugins/imageformats ANIPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_avif plugins/imageformats QAVIFPlugin Qt6::Gui avif)
_zganda_plugin(ALL kimg_dds plugins/imageformats QDDSPlugin Qt6::Gui)
_zganda_plugin(UNIX kimg_eps plugins/imageformats EPSPlugin Qt6::Gui Qt6::PrintSupport)
_zganda_plugin(ALL kimg_exr plugins/imageformats EXRPlugin Qt6::Gui OpenEXR::OpenEXR)
_zganda_plugin(ALL kimg_ff plugins/imageformats FFPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_hdr plugins/imageformats HDRPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_heif plugins/imageformats HEIFPlugin Qt6::Gui PkgConfig::ZgandaLibHeif)
_zganda_plugin(ALL kimg_iff plugins/imageformats IFFPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_jp2 plugins/imageformats JP2Plugin Qt6::Gui openjp2)
_zganda_plugin(ALL kimg_jxl plugins/imageformats QJpegXLPlugin Qt6::Gui PkgConfig::ZgandaLibJXL)
_zganda_plugin(ALL kimg_kra plugins/imageformats KraPlugin Qt6::Gui KF6::Archive)
_zganda_plugin(ALL kimg_pcx plugins/imageformats PCXPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_pfm plugins/imageformats PFMPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_pic plugins/imageformats SoftimagePICPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_psd plugins/imageformats PSDPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_pxr plugins/imageformats PXRPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_qoi plugins/imageformats QOIPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_ras plugins/imageformats RASPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_raw plugins/imageformats RAWPlugin Qt6::Gui PkgConfig::ZgandaLibRaw)
_zganda_plugin(ALL kimg_rgb plugins/imageformats RGBPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_sct plugins/imageformats ScitexPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_tga plugins/imageformats TGAPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_tim plugins/imageformats TIMPlugin Qt6::Gui)
_zganda_plugin(ALL kimg_xcf plugins/imageformats XCFPlugin Qt6::Gui)

_zganda_plugin(LINUX sonnet_hunspell plugins/kf6/sonnet HunspellClient
  KF6::SonnetCore hunspell::hunspell)
_zganda_plugin(APPLE sonnet_nsspellchecker plugins/kf6/sonnet NSSpellCheckerClient
  KF6::SonnetCore "-framework AppKit")
_zganda_plugin(WIN32 sonnet_ispellchecker plugins/kf6/sonnet ISpellCheckerClient
  KF6::SonnetCore)

_zganda_plugin(LINUX fcitx5platforminputcontextplugin plugins/platforminputcontexts
  QFcitx5PlatformInputContextPlugin
  Qt6::Core Qt6::Gui Qt6::GuiPrivate Qt6::DBus Qt6::Widgets PkgConfig::ZgandaXkbCommon
  Qt6::WaylandGlobalPrivate Qt6::WaylandClient Qt6::WaylandClientPrivate)
