# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

"""Lists, for each CMake package in a prefix, the imported targets its targets link to that the
package neither defines nor finds: a consumer of the static libraries must find those itself.

Usage: config-deps.py PREFIX
"""

import pathlib
import re
import sys

prefix = pathlib.Path(sys.argv[1])
defined = {}  # target name -> package directory
links = {}  # package directory -> set of linked target names
for targets in prefix.glob("lib/cmake/*/*Targets.cmake"):
    package = targets.parent.name
    text = targets.read_text()
    for name in re.findall(r"add_library\((\S+) (?:STATIC|SHARED|MODULE|OBJECT|INTERFACE) IMPORTED", text):
        defined[name] = package
    found = set()
    for value in re.findall(r'INTERFACE_LINK_LIBRARIES "([^"]*)"', text):
        found.update(re.findall(r"([A-Za-z0-9_]+::[A-Za-z0-9_.]+)", value))
    links.setdefault(package, set()).update(found)

for package in sorted(links):
    if not package.startswith(("KF6", "Breeze", "PlasmaIntegration")):
        continue
    config = "\n".join(p.read_text() for p in (prefix / "lib/cmake" / package).glob("*Config.cmake"))
    missing = []
    for target in sorted(links[package]):
        namespace, _, rest = target.partition("::")
        where = defined.get(target)
        if where == package:
            continue
        if namespace == "Qt6":
            # Public Qt modules come with any Qt6 package; private ones must be found by name.
            if rest.endswith("Private") and f"Qt6{rest}" not in config:
                missing.append(target)
        elif where is not None and where not in config:
            missing.append(target)
    if missing:
        print(f"{package}: {' '.join(missing)}")
