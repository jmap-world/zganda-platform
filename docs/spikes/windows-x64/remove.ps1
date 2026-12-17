# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Deletes each directory named on the command line that exists, and prints for each the time taken
# and the space it gave back on C:, then the total.
param([string[]] $Paths)
$free = { [math]::Round((Get-PSDrive C).Free / 1GB, 2) }
$start = & $free
$all = [Diagnostics.Stopwatch]::StartNew()
foreach ($path in $Paths) {
  if (-not (Test-Path -LiteralPath $path)) { "absent  $path"; continue }
  $before = & $free
  $sw = [Diagnostics.Stopwatch]::StartNew()
  cmd /c "rd /s /q `"$path`"" 2>&1 | Select-Object -First 3
  $left = Test-Path -LiteralPath $path
  "{0,7:N1} s  {1,6:N2} GiB  left={2}  {3}" -f $sw.Elapsed.TotalSeconds, ((& $free) - $before), $left, $path
}
"total {0:N1} s, {1:N2} GiB freed, C: now {2} GiB free" -f $all.Elapsed.TotalSeconds, ((& $free) - $start), (& $free)
