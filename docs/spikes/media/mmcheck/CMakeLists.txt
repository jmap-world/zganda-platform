# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

cmake_minimum_required(VERSION 3.22)
project(mmcheck LANGUAGES CXX)
find_package(Qt6 REQUIRED COMPONENTS Gui Multimedia)
qt_standard_project_setup()
qt_add_executable(mmcheck main.cpp)
target_link_libraries(mmcheck PRIVATE Qt6::Gui Qt6::Multimedia)
# The FFmpeg media backend, and the offscreen platform plugin so the check runs without a display.
qt_import_plugins(mmcheck INCLUDE Qt6::QFFmpegMediaPlugin Qt6::QOffscreenIntegrationPlugin)
