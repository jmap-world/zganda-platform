# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Prints the drives' free space, the processor, the page file, the volumes' file systems,
# Microsoft Defender's state and exclusions, and the Visual Studio installations.
Get-PSDrive -PSProvider FileSystem | Format-Table Name, @{n='UsedGiB';e={[math]::Round($_.Used/1GB,1)}}, @{n='FreeGiB';e={[math]::Round($_.Free/1GB,1)}} -AutoSize | Out-String -Width 200
Get-Volume | Where-Object DriveLetter | Format-Table DriveLetter, FileSystemType, FileSystemLabel, Size, SizeRemaining -AutoSize | Out-String -Width 200
Get-CimInstance Win32_Processor | Format-List Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed
"ProcessorCount=$([Environment]::ProcessorCount)"
Get-CimInstance Win32_ComputerSystem | Format-List TotalPhysicalMemory, Model, Manufacturer
Get-CimInstance Win32_PageFileUsage | Format-List Name, AllocatedBaseSize, CurrentUsage
Get-MpComputerStatus | Format-List AMRunningMode, AMServiceEnabled, AntivirusEnabled, RealTimeProtectionEnabled, OnAccessProtectionEnabled, IoavProtectionEnabled, BehaviorMonitorEnabled, IsTamperProtected
Get-MpPreference | Format-List DisableRealtimeMonitoring, DisableBehaviorMonitoring, DisableIOAVProtection, DisableScriptScanning, ExclusionPath, ExclusionProcess, ExclusionExtension
Get-Service WinDefend, WSearch, SysMain -ErrorAction SilentlyContinue | Format-Table Name, Status, StartType -AutoSize
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -all -products * -format text | Select-String -Pattern 'installationPath|installationVersion|displayName'
fsutil behavior query disablelastaccess
fsutil behavior query disable8dot3 C:
