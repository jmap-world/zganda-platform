# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

cmake_minimum_required(VERSION 3.22)
project(pdfcheck LANGUAGES CXX)
find_package(Qt6 REQUIRED COMPONENTS Gui Pdf)
qt_standard_project_setup()
qt_add_executable(pdfcheck main.cpp)
target_link_libraries(pdfcheck PRIVATE Qt6::Gui Qt6::Pdf)
# The offscreen platform plugin, so the check runs without a display.
qt_import_plugins(pdfcheck INCLUDE Qt6::QOffscreenIntegrationPlugin)
