# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Keeps the prefixes of a macOS machine's package managers out of every search CMake makes:
# Homebrew's /opt/homebrew, and /usr/local, where Homebrew on Intel and hand installs go. CMake
# searches both, as system prefixes and as the parents of the directories on PATH, so a library or
# package there would otherwise be found and linked from the build machine instead of from the
# layers below. The variable covers find_library(), find_path(), find_file(), find_program() and
# the config mode of find_package(); a find module's own searches use those commands. It does not
# cover the frameworks FindPython looks for, so the builds name their Python themselves.
#
# The CMake builds load this file with `cmake -C`, and Meson's CMake dependency lookups as their
# toolchain file, through homebrew-fence.ini.

set(CMAKE_IGNORE_PREFIX_PATH "/opt/homebrew;/usr/local" CACHE STRING
    "Prefixes of the build machine that no search may use")
