# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Keeps the prefixes of a macOS machine's package managers out of the searches CMake makes:
# Homebrew's /opt/homebrew, and /usr/local, where Homebrew on Intel and hand installs go. CMake
# searches both, as system prefixes and as the parents of the directories on PATH, so a library,
# program or package there would otherwise be found and used from the build machine instead of
# from the layers below. MacPorts' /opt/local and Fink's /sw are ignored as whole prefixes too:
# CMake counts them as system prefixes on macOS, and Qt leaves them in its searches once a module
# turns pkg-config on, which the QtPdf build does.
#
# CMAKE_IGNORE_PREFIX_PATH drops these prefixes from find_library(), find_path(), find_file(),
# find_program() and the config mode of find_package(). It ignores only a whole prefix, so
# CMAKE_IGNORE_PATH also drops the directories under Homebrew's two that find modules name by
# path, such as /opt/homebrew/lib and /opt/homebrew/Frameworks, and the program directories. Neither variable
# reaches the directories below those: FindPython searches Python.framework/Versions/<version>/bin
# under /opt/homebrew/Frameworks and /usr/local/Frameworks, so the builds name their Python
# themselves. Neither stops a module that tests a path with if(EXISTS) instead of a find command,
# as CMakeFindFrameworks does with /opt/homebrew/Frameworks; only a project on policy CMP0173 OLD
# can load that module.
#
# The CMake builds load this file with `cmake -C`, and Meson's CMake dependency lookups as their
# toolchain file, through homebrew-fence.ini. The build steps also run with every directory at or
# below either prefix taken off PATH.

set(CMAKE_IGNORE_PREFIX_PATH "/opt/homebrew;/usr/local;/opt/local;/sw" CACHE STRING
    "Prefixes of the build machine that no search may use")
set(CMAKE_IGNORE_PATH
    "/opt/homebrew/bin;/opt/homebrew/sbin;/opt/homebrew/lib;/opt/homebrew/include;/opt/homebrew/Frameworks;/usr/local/bin;/usr/local/sbin;/usr/local/lib;/usr/local/include;/usr/local/Frameworks"
    CACHE STRING "Directories of the build machine that no search may use")
