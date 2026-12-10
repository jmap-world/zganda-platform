# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

cmake_minimum_required(VERSION 3.25)

# The project builds one static library, so its compiler checks build a library too. A check that
# linked a program would link it with the variant's flags, which name the toolchain layer's run
# time libraries; the host compiler the tests use has none of them.
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

project(hello VERSION 1.0 LANGUAGES C)

add_library(hello STATIC hello.c)
install(TARGETS hello ARCHIVE DESTINATION lib)
install(FILES hello.h DESTINATION include)

# A prebuilt program the tests install as it is, to see the checks of the binaries a layer adds.
if(DEFINED HELLO_PROGRAM)
  install(PROGRAMS "${HELLO_PROGRAM}" DESTINATION bin)
endif()
