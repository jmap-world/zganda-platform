# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Two executables over the same static Qt and KDE prefix:
# - `linkset`, never built by build.rs, whose link line (read through CMake's file API) is what
#   the Rust program links: Qt's and KDE's libraries, their resource objects and the `_init`
#   objects that import each static QML plugin;
# - `control`, the same application written in C++ alone, built to tell a CMake-side failure
#   from a Rust-side one.

cmake_minimum_required(VERSION 3.25)
project(hello_probe LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

find_package(ECM REQUIRED NO_MODULE)
list(APPEND CMAKE_MODULE_PATH ${ECM_MODULE_PATH})

find_package(Qt6 REQUIRED COMPONENTS Core Gui GuiPrivate Widgets Qml Quick QuickControls2 Svg)
if(LINUX)
    # plasma-integration's dependencies (KIO and the rest) do not find all their own static
    # dependencies; find every installed KDE package first.
    include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/find-installed.cmake)
endif()
find_package(KF6Kirigami REQUIRED)
find_package(KF6KirigamiAddons REQUIRED)
find_package(KF6QQC2DesktopStyle REQUIRED)
find_package(KF6IconThemes REQUIRED)
# Every package whose QML modules are imported must be found, so that the plugin targets the
# modules name as their link targets exist here.
find_package(KF6Sonnet REQUIRED)
find_package(KF6I18n REQUIRED)
find_package(Breeze REQUIRED)
if(LINUX)
    find_package(PlasmaIntegration REQUIRED)
endif()

function(link_everything target)
    target_link_libraries(${target} PRIVATE
        Qt6::Core Qt6::Gui Qt6::GuiPrivate Qt6::Widgets Qt6::Qml Qt6::Quick Qt6::QuickControls2
        KF6::IconThemes
        Breeze::breeze6
        KF6::org.kde.desktop
    )
    qt_import_plugins(${target} INCLUDE Qt6::QOffscreenIntegrationPlugin)
    if(LINUX)
        target_link_libraries(${target} PRIVATE KDE::KDEPlasmaPlatformTheme6)
        target_compile_definitions(${target} PRIVATE HELLO_PLASMA_INTEGRATION)
    endif()
    # The QML the program loads, scanned for imports with imports/imports.qml (in this
    # directory, the target's own source directory, which qmlimportscanner always scans).
    set_target_properties(${target} PROPERTIES
        QT_QML_IMPORT_SCANNER_EXTRA_ROOT_PATHS "${CMAKE_CURRENT_SOURCE_DIR}/../qml")
endfunction()

qt_add_executable(linkset linkset.cpp)
link_everything(linkset)

qt_add_executable(control control.cpp ../cpp/app.cpp)
if(MSVC)
    # Qt's hybrid C runtime: the static C++ library and compiler runtime (/MT, set for every
    # target through CMAKE_MSVC_RUNTIME_LIBRARY), with the Universal CRT taken from the system.
    target_link_options(control PRIVATE /NODEFAULTLIB:libucrt.lib /DEFAULTLIB:ucrt.lib)
endif()
target_include_directories(control PRIVATE ../cpp)
link_everything(control)
qt_add_qml_module(control URI org.zganda.hello VERSION 1.0
    QML_FILES ../qml/Main.qml
    SOURCES greeter.h
    NO_RESOURCE_TARGET_PATH)
