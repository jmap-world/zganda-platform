# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Finds every KDE package already installed under the prefixes CMAKE_PREFIX_PATH names: each KF6
# package and Breeze. A KF6 package file may not find every package whose targets its static
# libraries name in their link interface, so that a project linking them fails to generate.
# Found first, those targets exist whichever package names them.
#
# It is meant to be included after a project's first project() call, once languages are
# enabled, and does its work once per configuration.

get_property(_find_installed_done GLOBAL PROPERTY FIND_INSTALLED_DONE)
if(_find_installed_done)
    return()
endif()
set_property(GLOBAL PROPERTY FIND_INSTALLED_DONE TRUE)

# ECM's find modules, which some KDE package files use to find their own dependencies.
find_package(ECM QUIET NO_MODULE)
if(ECM_FOUND)
    list(APPEND CMAKE_MODULE_PATH ${ECM_MODULE_PATH} ${ECM_FIND_MODULE_DIR})
endif()

set(_find_installed_configs)
foreach(_find_installed_prefix IN LISTS CMAKE_PREFIX_PATH)
    file(GLOB _find_installed_found LIST_DIRECTORIES false
        "${_find_installed_prefix}/lib/cmake/*/KF6*Config.cmake"
        "${_find_installed_prefix}/lib/cmake/Breeze/BreezeConfig.cmake")
    list(APPEND _find_installed_configs ${_find_installed_found})
endforeach()

# Two passes: a package found early in the first may need one found later in it.
foreach(_find_installed_pass 1 2)
    foreach(_find_installed_config IN LISTS _find_installed_configs)
        get_filename_component(_find_installed_name "${_find_installed_config}" NAME_WE)
        string(REGEX REPLACE "Config$" "" _find_installed_name "${_find_installed_name}")
        if(NOT ${_find_installed_name}_FOUND)
            find_package(${_find_installed_name} CONFIG QUIET)
        endif()
    endforeach()
endforeach()
