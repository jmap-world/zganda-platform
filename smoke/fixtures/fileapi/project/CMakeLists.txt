# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# The project whose file-API reply is the reader's test fixture: one executable, `linkset`,
# linking a library of the project, an imported static library that adds an object and an
# interface C++ source to its consumers, and a system library.

cmake_minimum_required(VERSION 3.25)
project(fileapi_fixture LANGUAGES CXX)

add_library(inproject STATIC inproject.cpp)

add_library(imported STATIC IMPORTED)
set_target_properties(imported PROPERTIES
    IMPORTED_LOCATION "${PREFIX}/lib/libimported.a"
    INTERFACE_INCLUDE_DIRECTORIES "${PREFIX}/include"
    INTERFACE_SOURCES "${PREFIX}/lib/objects/plugin_init.o;${PREFIX}/src/initializer.cpp")

add_executable(linkset linkset.cpp)
target_compile_definitions(linkset PRIVATE SMOKE_VALUE=2 SMOKE_FLAG)
target_link_libraries(linkset PRIVATE inproject imported m)
