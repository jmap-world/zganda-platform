# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Keeps the Windows runner's Strawberry Perl, in C:/Strawberry, out of the searches CMake makes.
# Strawberry Perl carries a MinGW toolchain with its own libraries and headers in C:/Strawberry/c,
# and its Perl in C:/Strawberry/perl. CMake takes the parent of each directory on PATH as a
# prefix, and FindPerl names C:/Strawberry/perl/bin by path, so a library, program or package
# there would otherwise be found and used instead of the layers below.
#
# CMAKE_IGNORE_PREFIX_PATH drops Strawberry's prefixes from find_library(), find_path(),
# find_file(), find_program() and the config mode of find_package(); CMAKE_IGNORE_PATH drops the
# directories under them that a find module names by path. Neither variable is recursive, and
# neither stops a project's own if(EXISTS) test of a path.
#
# The CMake builds load this file with `cmake -C`. The build steps also run with every directory
# below C:/Strawberry taken off PATH.

set(CMAKE_IGNORE_PREFIX_PATH
    "C:/Strawberry;C:/Strawberry/c;C:/Strawberry/perl;C:/Strawberry/perl/site;C:/Strawberry/perl/vendor"
    CACHE STRING "Prefixes of the build machine that no search may use")
set(CMAKE_IGNORE_PATH
    "C:/Strawberry/c/bin;C:/Strawberry/c/lib;C:/Strawberry/c/include;C:/Strawberry/perl/bin;C:/Strawberry/perl/site/bin;C:/Strawberry/perl/lib;C:/Strawberry/perl/site/lib;C:/Strawberry/perl/vendor/lib"
    CACHE STRING "Directories of the build machine that no search may use")
