# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Reports a Windows runner's disks, Visual Studio instances, MSVC toolsets and Windows SDKs; then
# installs one versioned MSVC toolset and one Windows SDK that the image lacks with
# `vs_installer.exe modify`, and checks that `vcvarsall.bat` selects exactly those.
$ErrorActionPreference = 'Continue'
Set-StrictMode -Version Latest

function Show-Disk([string]$label) {
  Write-Host "== disk: $label"
  Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null } |
    Format-Table Name, Root, @{ n = 'UsedGB'; e = { [math]::Round($_.Used / 1GB, 1) } },
      @{ n = 'FreeGB'; e = { [math]::Round($_.Free / 1GB, 1) } } -AutoSize | Out-String | Write-Host
  Get-Volume | Where-Object DriveLetter | Format-Table DriveLetter, FileSystem,
    @{ n = 'SizeGB'; e = { [math]::Round($_.Size / 1GB, 1) } },
    @{ n = 'FreeGB'; e = { [math]::Round($_.SizeRemaining / 1GB, 1) } } -AutoSize | Out-String | Write-Host
}

Write-Host "== machine"
Write-Host "arch: $env:PROCESSOR_ARCHITECTURE; cores: $env:NUMBER_OF_PROCESSORS"
(Get-CimInstance Win32_OperatingSystem) | Format-List Caption, Version, BuildNumber | Out-String | Write-Host
Write-Host "image: $env:ImageOS $env:ImageVersion"
Write-Host "workspace: $env:GITHUB_WORKSPACE; temp: $env:RUNNER_TEMP"
Show-Disk 'start'

$installerDir = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer"
$vswhere = Join-Path $installerDir 'vswhere.exe'
$installer = Join-Path $installerDir 'vs_installer.exe'

Write-Host "== Visual Studio instances"
$all = & $vswhere -all -prerelease -products * -format json | ConvertFrom-Json
foreach ($i in $all) {
  Write-Host ("{0} | {1} | {2} | {3} | {4}" -f $i.displayName, $i.installationVersion,
    $i.catalog.productDisplayVersion, $i.installationPath, $i.instanceId)
}
$vs = & $vswhere -latest -prerelease -products * -format json | ConvertFrom-Json | Select-Object -First 1
$vsPath = $vs.installationPath
Write-Host "using: $vsPath"

function Get-MsvcDirs { (Get-ChildItem "$vsPath\VC\Tools\MSVC" -Directory).Name | Sort-Object { [version]$_ } }
function Get-SdkDirs { (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\Include" -Directory).Name | Where-Object { $_ -match '^10\.' } | Sort-Object { [version]$_ } }

$msvcBefore = @(Get-MsvcDirs)
$sdkBefore = @(Get-SdkDirs)
Write-Host "MSVC toolsets: $($msvcBefore -join ', ')"
Write-Host "Windows SDKs: $($sdkBefore -join ', ')"
Write-Host "-- VC\Auxiliary\Build version files"
Get-ChildItem "$vsPath\VC\Auxiliary\Build" -Filter 'Microsoft.VCToolsVersion.*' | ForEach-Object {
  if ($_.Extension -eq '.txt') { Write-Host "$($_.Name): $((Get-Content $_.FullName -Raw).Trim())" }
  else { Write-Host $_.Name }
}

Write-Host "== installed packages: toolsets and SDKs"
$pk = & $vswhere -latest -prerelease -products * -include packages -format json | ConvertFrom-Json
$installedIds = @($pk[0].packages | ForEach-Object { $_.id })
$installedIds | Where-Object {
  $_ -match '^Microsoft\.VisualStudio\.(Component\.VC\.(\d|Tools)|Component\.Windows1[01]SDK|ComponentGroup\.VC\.Tools)'
} | Sort-Object -Unique | ForEach-Object { Write-Host "  $_" }

Write-Host "== the installer's catalog: versioned toolsets and SDKs on offer"
$catalog = Get-ChildItem 'C:\ProgramData\Microsoft\VisualStudio\Packages\_Instances' -Recurse -Filter catalog.json -ErrorAction SilentlyContinue |
  Select-Object -First 1
if (-not $catalog) {
  $catalog = Get-ChildItem 'C:\ProgramData\Microsoft\VisualStudio' -Recurse -Filter catalog.json -ErrorAction SilentlyContinue |
    Select-Object -First 1
}
Write-Host "catalog: $($catalog.FullName)"
$text = Get-Content $catalog.FullName -Raw
$suffix = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'ARM64' } else { 'x86\.x64' }
$toolIds = [regex]::Matches($text, "Microsoft\.VisualStudio\.Component\.VC\.(\d+\.\d+\.\d+\.\d+)\.$suffix(?=`")") |
  ForEach-Object { $_.Value } | Sort-Object -Unique
$sdkIds = [regex]::Matches($text, 'Microsoft\.VisualStudio\.Component\.Windows1[01]SDK\.\d+(?=")') |
  ForEach-Object { $_.Value } | Sort-Object -Unique
Write-Host "versioned toolsets ($suffix):"
$toolIds | ForEach-Object { Write-Host "  $_$(if ($installedIds -contains $_) { ' (installed)' })" }
Write-Host "SDKs:"
$sdkIds | ForEach-Object { Write-Host "  $_$(if ($installedIds -contains $_) { ' (installed)' })" }

# The toolset to install: v14.44 (the last of Visual Studio 2022) if offered and missing,
# otherwise the newest versioned toolset that is missing.
$missingTools = @($toolIds | Where-Object { $installedIds -notcontains $_ })
$tool = $missingTools | Where-Object { $_ -match '\.VC\.14\.44\.' } | Select-Object -First 1
if (-not $tool) { $tool = $missingTools | Sort-Object { [version]($_ -replace '^.*\.VC\.(\d+\.\d+)\..*$', '$1') } -Descending | Select-Object -First 1 }
$missingSdks = @($sdkIds | Where-Object { $installedIds -notcontains $_ -and $sdkBefore -notcontains "10.0.$(($_ -split '\.')[-1]).0" })
$sdk = $missingSdks | Sort-Object { [int](($_ -split '\.')[-1]) } -Descending | Select-Object -First 1
Write-Host "chosen toolset component: $tool"
Write-Host "chosen SDK component: $sdk"

$add = @()
if ($tool) { $add += @('--add', $tool) }
if ($sdk) { $add += @('--add', $sdk) }
if ($add.Count -gt 0) {
  $argList = @('modify', '--installPath', "`"$vsPath`"") + $add + @('--quiet', '--norestart', '--nocache')
  Write-Host "== vs_installer.exe $($argList -join ' ')"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $installer -ArgumentList $argList -Wait -PassThru
  $sw.Stop()
  Write-Host "TIMING vs-installer-modify $([int]$sw.Elapsed.TotalSeconds)s exit $($p.ExitCode)"
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Get-ChildItem $env:TEMP -Filter 'dd_*' | Sort-Object LastWriteTime | Select-Object -Last 2 |
      ForEach-Object { Write-Host "--- $($_.Name)"; Get-Content $_.FullName -Tail 40 | Write-Host }
  }
}
Show-Disk 'after install'

$msvcAfter = @(Get-MsvcDirs)
$sdkAfter = @(Get-SdkDirs)
$newMsvc = @($msvcAfter | Where-Object { $msvcBefore -notcontains $_ })
$newSdk = @($sdkAfter | Where-Object { $sdkBefore -notcontains $_ })
Write-Host "MSVC toolsets now: $($msvcAfter -join ', '); new: $($newMsvc -join ', ')"
Write-Host "Windows SDKs now: $($sdkAfter -join ', '); new: $($newSdk -join ', ')"

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$vcvarsall = "$vsPath\VC\Auxiliary\Build\vcvarsall.bat"
$work = Join-Path $env:RUNNER_TEMP 'vcvars'
New-Item -ItemType Directory -Force $work | Out-Null
Set-Content -Path "$work\hello.cpp" -Value "#include <cstdio>`nint main() { std::printf(`"%d\n`", _MSC_FULL_VER); return 0; }"

function Test-Vcvars([string]$sdkArg, [string]$verArg) {
  Write-Host "== vcvarsall.bat $arch $sdkArg -vcvars_ver=$verArg"
  $cmd = @"
@echo off
call "$vcvarsall" $arch $sdkArg -vcvars_ver=$verArg
if errorlevel 1 (echo VCVARS-ERRORLEVEL %errorlevel% & exit /b 1)
echo VCToolsVersion=%VCToolsVersion%
echo WindowsSDKVersion=%WindowsSDKVersion%
echo UCRTVersion=%UCRTVersion%
where cl
cd /d "$work"
cl /nologo /EHsc /O2 hello.cpp /Fe:hello.exe >nul || exit /b 2
hello.exe
"@
  Set-Content -Path "$work\t.cmd" -Value $cmd -Encoding ascii
  & cmd.exe /d /c "$work\t.cmd" 2>&1 | ForEach-Object { Write-Host "  $_" }
  Write-Host "  exit $LASTEXITCODE"
}

$sdkVer = if ($newSdk.Count -gt 0) { $newSdk[-1] } else { $sdkAfter[-1] }
if ($newMsvc.Count -gt 0) {
  $full = $newMsvc[-1]
  $short = ($full -split '\.')[0..1] -join '.'
  Test-Vcvars $sdkVer $short
  Test-Vcvars $sdkVer $full
}
# The image's default toolset, by its full version, with its newest SDK.
Test-Vcvars $sdkBefore[-1] $msvcBefore[-1]
# A toolset that is not installed must make vcvarsall fail rather than fall back.
Test-Vcvars $sdkBefore[-1] '14.10'
Write-Host 'DONE'
