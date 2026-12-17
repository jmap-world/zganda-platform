# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Sizes, in parallel, every directory one level below C:\ and below its program, data and tool
# directories, by robocopy's listing, which skips junctions, and prints those of 300 MiB or more,
# largest first. The Windows directory, which cannot be removed, is left out.
$roots = @('C:\', 'C:\Program Files', 'C:\Program Files (x86)', 'C:\ProgramData', 'C:\hostedtoolcache\windows', 'C:\Users\runneradmin', 'C:\Users\runneradmin\AppData\Local', 'C:\Users\runneradmin\AppData\Roaming')
$dirs = foreach ($root in $roots) {
  Get-ChildItem -LiteralPath $root -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $_.FullName -ne 'C:\Windows' -and $_.FullName -notin $roots } |
    Select-Object -ExpandProperty FullName
}
$sw = [Diagnostics.Stopwatch]::StartNew()
$dirs | ForEach-Object -ThrottleLimit 8 -Parallel {
  $out = robocopy $_ NUL /L /S /XJ /NFL /NDL /NJH /BYTES /R:0 /W:0
  $line = $out | Where-Object { $_ -match '^\s*Bytes :' } | Select-Object -First 1
  $bytes = if ($line -match 'Bytes :\s+(\d+)') { [double]$Matches[1] } else { 0 }
  [pscustomobject]@{ MiB = [math]::Round($bytes / 1MB); Path = $_ }
} | Where-Object MiB -ge 300 | Sort-Object MiB -Descending | Format-Table -AutoSize | Out-String -Width 220
"survey took $([math]::Round($sw.Elapsed.TotalSeconds)) s"
