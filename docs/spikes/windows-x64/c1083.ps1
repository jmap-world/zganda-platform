# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Compiles with /GL, first with TMP spelled with forward slashes, then a precompiled header named
# with a forward slash and a path map, as CMake gives Qt's, to see whether the `cl` on PATH has the
# C1083 fault of c2.dll 19.52.37029. Prints each exit code; fails on nothing.
$root = 'D:\c1083'
New-Item -ItemType Directory -Force -Path "$root\tmp", "$root\pch\sub" | Out-Null
Set-Location $root
cmd /c "cl 2>&1" | Select-Object -First 1
'int f(int x) { return x * 3; }' | Set-Content -Encoding ascii a.cpp
$env:TMP = 'D:/c1083/tmp'; $env:TEMP = 'D:/c1083/tmp'
cmd /c "cl /nologo /c /O2 /GL a.cpp 2>&1"
"tmp-forward-slash exit $LASTEXITCODE"
$env:TMP = 'D:\c1083\tmp'; $env:TEMP = 'D:\c1083\tmp'
'#include <vector>' | Set-Content -Encoding ascii pch\pch.h
"#include `"pch.h`"`nint g() { return 1; }" | Set-Content -Encoding ascii pch\pch.cpp
"#include `"pch.h`"`nint h() { std::vector<int> v{1}; return v[0]; }" | Set-Content -Encoding ascii pch\b.cpp
Set-Location "$root\pch"
cmd /c "cl /nologo /c /O2 /GL /EHsc /pathmap:D:/c1083=. /Yc`"pch.h`" /FpD:/c1083/pch\sub\x.pch /Fosub\pch.obj pch.cpp 2>&1"
"pch-create exit $LASTEXITCODE"
cmd /c "cl /nologo /c /O2 /GL /EHsc /pathmap:D:/c1083=. /Yu`"pch.h`" /FpD:/c1083/pch\sub\x.pch /Fosub\b.obj b.cpp 2>&1"
"pch-use exit $LASTEXITCODE"
