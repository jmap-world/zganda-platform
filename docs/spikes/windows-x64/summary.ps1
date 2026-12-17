# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Averages the samples monitor.ps1 wrote: the system counters (names starting with @, in % of all
# cores) and the processor time of each process name (in % of one core), the largest first.
param([string] $In)
$rows = Import-Csv $In
$samples = ($rows | Select-Object -ExpandProperty time -Unique).Count
"samples: $samples (15 s each), cores: $([Environment]::ProcessorCount)"
$rows | Group-Object name | ForEach-Object {
  $sum = ($_.Group | Measure-Object -Property { [double]$_.value } -Sum).Sum
  [pscustomobject]@{ name = $_.Name; mean = [math]::Round($sum / $samples, 2) }
} | Sort-Object mean -Descending | Select-Object -First 25 | Format-Table -AutoSize | Out-String -Width 200
