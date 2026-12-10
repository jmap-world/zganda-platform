# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Builds the PE fixtures of the binary checks from hello.c with MSVC: `hardened.exe`, with every
# flag of the platform's release variant, and one `no-<check>.exe` for each check, built without
# the flag that check looks for. Where link.exe would turn the property on by default, the flag's
# opposite is added too, so that the fixture lacks it. build.txt records the compiler, the MSVC
# toolset and Windows SDK, and every command line. Runs inside the environment vcvarsall.bat set.
# Usage: make.ps1 <flags directory written by prepare.ts> <output directory>
param(
  [Parameter(Mandatory = $true)][string]$FlagsDir,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'

if (-not $env:VCToolsVersion) { throw 'VCToolsVersion is not set: run vcvarsall.bat first' }
if (-not $env:WindowsSDKVersion) { throw 'WindowsSDKVersion is not set: run vcvarsall.bat first' }

foreach ($line in Get-Content (Join-Path $FlagsDir 'env.txt')) {
  $name, $value = $line -split '=', 2
  [Environment]::SetEnvironmentVariable($name, $value)
}
$cflags = @(Get-Content (Join-Path $FlagsDir 'cflags.txt'))
$ldflags = @(Get-Content (Join-Path $FlagsDir 'ldflags.txt'))
$variant = (Get-Content (Join-Path $FlagsDir 'variant.txt')).Trim()

# Each removal: the check, the flag left out of the compile and link flags, and the flag added in
# its place. CET shadow stacks exist on x64 only. Two fixtures are made below from the hardened
# one instead. link.exe refuses `/DYNAMICBASE:NO` for arm64. A program built with `/GS-` still
# has the security cookie of the C runtime it links statically, whose load configuration names
# it, so `/GS-` leaves nothing the gs check could see.
$arm64 = $variant.StartsWith('windows-arm64-')
$removals = @()
if (-not $arm64) {
  $removals += @{ Check = 'dynamic-base'; Left = '/DYNAMICBASE'; Compile = @(); Link = @('/DYNAMICBASE:NO') }
}
$removals += @(
  @{ Check = 'high-entropy-va'; Left = '/HIGHENTROPYVA'; Compile = @(); Link = @('/HIGHENTROPYVA:NO') },
  @{ Check = 'nx-compat'; Left = ''; Compile = @(); Link = @('/NXCOMPAT:NO') },
  @{ Check = 'guard-cf'; Left = '/guard:cf'; Compile = @(); Link = @() }
)
if ($variant.StartsWith('windows-x64-')) {
  $removals += @{ Check = 'cet-compat'; Left = '/CETCOMPAT'; Compile = @(); Link = @('/CETCOMPAT:NO') }
}

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$objects = Join-Path $Out 'obj'
New-Item -ItemType Directory -Force -Path $objects | Out-Null
$record = Join-Path $Out 'build.txt'
$cl = (Get-Command cl.exe).Source
# cl prints its banner, which names its version, to the error stream, and its usage after it.
$banner = & $cl 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match 'Version' } | Select-Object -First 1
@(
  "variant: $variant",
  "compiler: $cl",
  $banner,
  "MSVC toolset: $env:VCToolsVersion",
  "Windows SDK: $env:WindowsSDKVersion",
  ''
) | Set-Content -Path $record

# Builds one fixture from the compile and link flags given, and records the command.
function Build-Fixture([string]$Name, [string[]]$Compile, [string[]]$Link) {
  $exe = Join-Path $Out "$Name.exe"
  $command = @('/nologo') + $Compile + @('hello.c', "/Fe:$exe", "/Fo:$objects\", '/link') + $Link
  Add-Content -Path $record -Value "${Name}: cl $($command -join ' ')`n"
  Push-Location $PSScriptRoot
  try {
    & $cl @command
    if ($LASTEXITCODE -ne 0) { throw "cl failed on $Name (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

Build-Fixture 'hardened' $cflags $ldflags

foreach ($removal in $removals) {
  $keptC = @($cflags | Where-Object { $_ -cne $removal.Left })
  $keptLd = @($ldflags | Where-Object { $_ -cne $removal.Left })
  if ($removal.Left -and $keptC.Count -eq $cflags.Count -and $keptLd.Count -eq $ldflags.Count) {
    throw "the variant's flags hold no $($removal.Left), which the $($removal.Check) check looks for"
  }
  Build-Fixture "no-$($removal.Check)" ($keptC + $removal.Compile) ($keptLd + $removal.Link)
}

# The optional header follows the 4-byte signature and the 20-byte file header, at the offset the
# DOS header holds at 0x3C. IMAGE_DLLCHARACTERISTICS_DYNAMIC_BASE is bit 0x40 of its 16-bit
# DllCharacteristics field, 70 bytes in.
$hardened = [IO.File]::ReadAllBytes((Join-Path $Out 'hardened.exe'))
$optional = [BitConverter]::ToInt32($hardened, 0x3C) + 4 + 20
if ($arm64) {
  $bytes = $hardened.Clone()
  $bytes[$optional + 70] = $bytes[$optional + 70] -band 0xBF
  [IO.File]::WriteAllBytes((Join-Path $Out 'no-dynamic-base.exe'), $bytes)
  Add-Content -Path $record -Value "no-dynamic-base: the hardened fixture with DYNAMIC_BASE (0x40) cleared in DllCharacteristics`n"
}

# The load configuration is data directory 10 of the PE32+ optional header, whose directories
# start 112 bytes in, 8 bytes each: its address, then its size. The section headers, 40 bytes each,
# follow the optional header, whose size the file header holds at offset 16; each maps an address
# range (VirtualAddress at 12, SizeOfRawData at 16) to a place in the file (PointerToRawData at
# 20). The 8-byte SecurityCookie is 0x58 bytes into IMAGE_LOAD_CONFIG_DIRECTORY64.
$bytes = $hardened.Clone()
$config = [BitConverter]::ToUInt32($bytes, $optional + 112 + 10 * 8)
$sections = [BitConverter]::ToUInt16($bytes, $optional - 20 + 2)
$table = $optional + [BitConverter]::ToUInt16($bytes, $optional - 20 + 16)
$cookie = -1
for ($i = 0; $i -lt $sections; $i++) {
  $header = $table + 40 * $i
  $address = [BitConverter]::ToUInt32($bytes, $header + 12)
  $size = [BitConverter]::ToUInt32($bytes, $header + 16)
  if ($config -ge $address -and $config -lt $address + $size) {
    $cookie = $config - $address + [BitConverter]::ToUInt32($bytes, $header + 20) + 0x58
  }
}
if ($cookie -lt 0) { throw 'the hardened fixture has no load configuration' }
for ($i = 0; $i -lt 8; $i++) { $bytes[$cookie + $i] = 0 }
[IO.File]::WriteAllBytes((Join-Path $Out 'no-gs.exe'), $bytes)
Add-Content -Path $record -Value "no-gs: the hardened fixture with SecurityCookie set to 0 in the load configuration`n"

Remove-Item -Recurse -Force $objects
