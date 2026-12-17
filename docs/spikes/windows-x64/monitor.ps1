# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Samples, every 15 seconds until stopped, the processor's busy, user and kernel time, the disks'
# busy time and queue, and the processor time of each process name, and appends one CSV line per
# sample and process name to the file given.
param([string] $Out)
$counters = @(
  '\Processor(_Total)\% Processor Time',
  '\Processor(_Total)\% User Time',
  '\Processor(_Total)\% Privileged Time',
  '\PhysicalDisk(_Total)\% Disk Time',
  '\PhysicalDisk(_Total)\Avg. Disk Queue Length',
  '\Process(*)\% Processor Time'
)
'time,name,value' | Set-Content -Encoding ascii $Out
Get-Counter -Counter $counters -SampleInterval 15 -Continuous | ForEach-Object {
  $time = $_.Timestamp.ToString('s')
  $byName = @{}
  foreach ($s in $_.CounterSamples) {
    if ($s.Path -like '*\process(*') {
      if ($s.InstanceName -in @('_total', 'idle')) { continue }
      $name = $s.InstanceName -replace '#\d+$', ''
      $byName[$name] = ($byName[$name] ?? 0) + $s.CookedValue
    } else {
      $byName['@' + ($s.Path -replace '^.*\\', '')] = $s.CookedValue
    }
  }
  $lines = foreach ($k in $byName.Keys) { '{0},{1},{2:N2}' -f $time, $k, $byName[$k] }
  $lines | Add-Content -Encoding ascii $Out
}
