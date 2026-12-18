# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Keeps the libraries, headers and programs the Windows runner image installs out of the searches
# CMake makes, so that a build finds only the layers below, MSVC, the Windows SDK and the tools the
# repository pins. The image carries several toolchains with their own libraries: Strawberry
# Perl's MinGW, the MinGW in C:/mingw64, Git's MinGW and MSYS runtime, a Win64 OpenSSL, vcpkg,
# LLVM, Chocolatey's packages, ImageMagick, a CMake, and the hosted Python, Ruby and Go. CMake
# searches C:/Program Files and the parent of each directory on PATH as prefixes, and find modules
# name some of these places by path, such as FindPerl's C:/Strawberry/perl/bin.
#
# Each root below is ignored as a prefix by find_library(), find_path(), find_file(),
# find_program() and the config mode of find_package() (CMAKE_IGNORE_PREFIX_PATH), and the root
# itself with its bin, sbin, lib and include directories is ignored as a directory
# (CMAKE_IGNORE_PATH). A root whose name holds a version is found with a glob when CMake starts.
# Neither variable is recursive: a find module that names a deeper directory by path, as
# FindOpenSSL does with lib/VC/x64/MD under C:/Program Files/OpenSSL, still reaches it.
#
# The CMake builds load this file with `cmake -C`, and Meson's CMake dependency lookups as their
# toolchain file, through windows-fence.ini. The build steps also run with PATH holding only
# Windows', MSVC's, the Windows SDK's, mise's and the pinned tools' directories.

set(_fence_roots
    "C:/Strawberry"
    "C:/Strawberry/c"
    "C:/Strawberry/perl"
    "C:/Strawberry/perl/site"
    "C:/Strawberry/perl/vendor"
    "C:/mingw64"
    "C:/Program Files/Git"
    "C:/Program Files/Git/mingw64"
    "C:/Program Files/Git/ucrt64"
    "C:/Program Files/Git/usr"
    "C:/Program Files/OpenSSL"
    "C:/vcpkg"
    "C:/ProgramData/chocolatey"
    "C:/Program Files/CMake"
    "C:/Program Files/LLVM"
    "C:/Program Files (x86)/LLVM"
    "C:/tools/php")
file(GLOB _fence_versioned LIST_DIRECTORIES true
    "C:/vcpkg/installed/*"
    "C:/Program Files/ImageMagick-*"
    "C:/hostedtoolcache/windows/Python/*/x64"
    "C:/hostedtoolcache/windows/Ruby/*/x64"
    "C:/hostedtoolcache/windows/go/*/x64")
list(APPEND _fence_roots ${_fence_versioned})

set(_fence_paths "C:/Program Files/Git/cmd")
foreach(_fence_root IN LISTS _fence_roots)
    list(APPEND _fence_paths "${_fence_root}" "${_fence_root}/bin" "${_fence_root}/sbin"
         "${_fence_root}/lib" "${_fence_root}/include")
endforeach()
list(APPEND _fence_paths "C:/Strawberry/perl/site/bin" "C:/Strawberry/perl/site/lib"
     "C:/Strawberry/perl/vendor/lib" "C:/Strawberry/perl/lib")

set(CMAKE_IGNORE_PREFIX_PATH "${_fence_roots}" CACHE STRING
    "Prefixes of the build machine that no search may use")
set(CMAKE_IGNORE_PATH "${_fence_paths}" CACHE STRING
    "Directories of the build machine that no search may use")
unset(_fence_roots)
unset(_fence_versioned)
unset(_fence_paths)
unset(_fence_root)
