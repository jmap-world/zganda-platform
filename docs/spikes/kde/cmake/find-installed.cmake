# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Included after a package's project() calls, once languages are enabled. Finds every KDE package already installed in
# the prefix, so that the imported targets a static library names among its link dependencies
# exist even where that library's package does not find them itself. config-deps.py lists, for
# each package, the dependencies this covers.

get_property(_found_installed GLOBAL PROPERTY _FIND_INSTALLED_DONE)
if(_found_installed)
    return()
endif()
set_property(GLOBAL PROPERTY _FIND_INSTALLED_DONE TRUE)

find_package(ECM QUIET NO_MODULE)
if(ECM_FOUND)
    list(APPEND CMAKE_MODULE_PATH ${ECM_MODULE_PATH} ${ECM_FIND_MODULE_DIR})
endif()
file(GLOB _installed_configs LIST_DIRECTORIES false
    "${CMAKE_PREFIX_PATH}/lib/cmake/*/KF6*Config.cmake"
    "${CMAKE_PREFIX_PATH}/lib/cmake/*/BreezeConfig.cmake")
# Two passes: a package found in the first may need one found later in it.
foreach(_pass 1 2)
    foreach(_config IN LISTS _installed_configs)
        get_filename_component(_name "${_config}" NAME_WE)
        string(REGEX REPLACE "Config$" "" _name "${_name}")
        if(NOT ${_name}_FOUND)
            find_package(${_name} CONFIG QUIET)
        endif()
    endforeach()
endforeach()
