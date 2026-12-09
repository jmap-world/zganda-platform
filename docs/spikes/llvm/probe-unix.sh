#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Reports a macOS or Linux runner's disks, and on macOS its Xcode versions, whether
# `xcode-select -s` switches between them, and the size of LLVM's macOS release archive.
set -euo pipefail

now() { date +%s; }
mark() { echo "TIMING $1 $(($(now) - $2))s"; }

echo "== machine"
uname -a
case "$(uname -s)" in
Darwin)
  sw_vers
  sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize
  echo "== disks"
  df -h
  diskutil list || true

  echo "== Xcode"
  ls -d /Applications/Xcode* || true
  ls -ld /Applications/Xcode.app
  echo "selected: $(xcode-select -p)"
  xcodebuild -version
  for x in /Applications/Xcode_*.app; do
    [ -L "$x" ] && echo "$x -> $(readlink "$x")"
  done
  for x in /Applications/Xcode_*.app; do
    [ -L "$x" ] && continue
    sudo xcode-select -s "$x"
    echo "-- after xcode-select -s $x: $(xcode-select -p)"
    xcodebuild -version | tr '\n' ' '
    echo
    echo "   SDK $(xcrun --sdk macosx --show-sdk-version) at $(xcrun --sdk macosx --show-sdk-path)"
    echo "   clang: $(xcrun clang --version | head -1)"
    echo "   ld: $(xcrun ld -v 2>&1 | head -1)"
  done
  sudo xcode-select -r
  echo "reset to: $(xcode-select -p)"

  echo "== LLVM's macOS archive"
  W="$RUNNER_TEMP/llvm-mac"
  mkdir -p "$W"
  cd "$W"
  t=$(now)
  curl -fsSL --retry 5 -o llvm.tar.zst \
    https://github.com/llvm/llvm-project/releases/download/llvmorg-23.1.5/LLVM-23.1.5-macOS-ARM64.tar.zst
  mark download "$t"
  echo "503de30ef90311e0b143623801b19af2250adac6d69faed65ad0051170202e3b  llvm.tar.zst" | shasum -a 256 -c -
  echo "SIZE download $(stat -f %z llvm.tar.zst) bytes"
  t=$(now)
  mkdir llvm
  # The archive's zstd frames use a 1 GiB window; zstd decodes past 128 MiB only when told to.
  zstd -dc --long=31 llvm.tar.zst | tar -C llvm --strip-components=1 -xf -
  mark unpack "$t"
  rm llvm.tar.zst
  echo "SIZE unpacked $(du -sk llvm | cut -f1) KiB ($(du -sh llvm | cut -f1))"
  du -sh llvm/* | sort -h
  ./llvm/bin/clang --version | head -1
  RD=$(./llvm/bin/clang -print-resource-dir)
  find "$RD/lib" -type f | sed "s|$RD/||" | sort
  find llvm/lib -maxdepth 2 \( -name 'libc++*' -o -name 'libunwind*' \) | sort
  df -h "$W"
  ;;
Linux)
  nproc
  grep -m1 'model name' /proc/cpuinfo || lscpu | head -20
  free -g
  echo "== disks"
  df -h
  lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT || true
  findmnt /mnt || echo "/mnt is not a separate mount"
  ls -la /mnt || true
  if sudo touch /mnt/.probe 2>/dev/null; then
    echo "/mnt is writable by sudo"
    sudo rm /mnt/.probe
  fi
  echo "== docker's data root"
  docker info --format '{{.DockerRootDir}} {{.Driver}}' || true
  ;;
esac
echo DONE
