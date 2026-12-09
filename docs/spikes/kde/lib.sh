# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

# Shared helpers for the static Qt and KDE spike scripts. Sourced, never run.
# Inputs: WORK (scratch directory), PREFIX (install prefix), SPIKE (this directory).

set -euo pipefail

: "${WORK:?WORK must be set}"
: "${PREFIX:?PREFIX must be set}"
SPIKE="${SPIKE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
DOWNLOADS="${DOWNLOADS:-$WORK/downloads}"
METRICS="${METRICS:-$WORK/metrics.tsv}"
mkdir -p "$WORK" "$DOWNLOADS" "$PREFIX"

case "$(uname -s)" in
  Darwin) HOST_OS=macos ;;
  Linux) HOST_OS=linux ;;
  MINGW* | MSYS* | CYGWIN*) HOST_OS=windows ;;
  *) echo "unknown host $(uname -s)" >&2; exit 1 ;;
esac
export HOST_OS

if [ "$HOST_OS" = windows ]; then
  JOBS="${NUMBER_OF_PROCESSORS:-4}"
elif [ "$HOST_OS" = macos ]; then
  JOBS="$(sysctl -n hw.ncpu)"
else
  JOBS="$(nproc)"
fi
export CMAKE_BUILD_PARALLEL_LEVEL="$JOBS"

# Paths handed to CMake on Windows must be Windows paths.
native() {
  if [ "$HOST_OS" = windows ]; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

# Used kilobytes on the file system holding $WORK.
used_kb() {
  df -Pk "$WORK" | awk 'NR==2 {print $3}'
}

# Samples disk use every 5 s into $1 until the file $1.stop appears; keeps the maximum.
sample_disk() {
  local out="$1" max=0 now
  while [ ! -e "$out.stop" ]; do
    now="$(used_kb)"
    if [ "$now" -gt "$max" ]; then max="$now"; echo "$max" >"$out"; fi
    sleep 5
  done
}

# step NAME COMMAND...: runs the command, records wall seconds, disk used before, peak and
# after, and the sizes of $PREFIX and $WORK/build, in $METRICS.
step() {
  local name="$1"; shift
  local before start end peak after rc=0
  before="$(used_kb)"
  rm -f "$WORK/.peak" "$WORK/.peak.stop"
  sample_disk "$WORK/.peak" &
  local sampler=$!
  start="$(date +%s)"
  echo "::group::$name"
  set +e
  ( set -e; "$@" )
  rc=$?
  set -e
  echo "::endgroup::"
  end="$(date +%s)"
  touch "$WORK/.peak.stop"
  wait "$sampler" 2>/dev/null || true
  peak="$(cat "$WORK/.peak" 2>/dev/null || echo "$before")"
  after="$(used_kb)"
  local prefix_mb build_mb
  prefix_mb="$(du -sm "$PREFIX" 2>/dev/null | awk '{print $1}')"
  build_mb="$(du -sm "$WORK/build" 2>/dev/null | awk '{print $1}')"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$((end - start))" "$((before / 1024))" \
    "$((peak / 1024))" "$((after / 1024))" "${prefix_mb:-0}" "${build_mb:-0}" "$rc" >>"$METRICS"
  echo "TIMING $name seconds=$((end - start)) used_before_mb=$((before / 1024)) peak_mb=$((peak / 1024)) after_mb=$((after / 1024)) prefix_mb=${prefix_mb:-0} build_mb=${build_mb:-0} rc=$rc"
  return "$rc"
}

# Fetches NAME's tarball from sources.txt, checks its sha256, unpacks it under $WORK/src and
# prints the source directory.
fetch() {
  local name="$1" line version url sha file dir
  line="$(awk -v n="$name" '$1 == n {print; exit}' "$SPIKE/sources.txt")"
  [ -n "$line" ] || { echo "no source for $name" >&2; return 1; }
  read -r _ version url sha <<<"$line"
  file="$DOWNLOADS/${url##*/}"
  if [ ! -f "$file" ]; then
    curl -fsSL --retry 5 -o "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  local got
  if command -v sha256sum >/dev/null; then got="$(sha256sum "$file" | awk '{print $1}')"
  else got="$(shasum -a 256 "$file" | awk '{print $1}')"; fi
  [ "$got" = "$sha" ] || { echo "sha256 mismatch for $file: $got" >&2; return 1; }
  mkdir -p "$WORK/src"
  dir="$WORK/src/$(basename "$file" .tar.xz)"
  if [ ! -d "$dir" ]; then
    tar -xJf "$file" -C "$WORK/src"
    local p
    for p in "$SPIKE"/patches/"$name"-*.patch; do
      [ -e "$p" ] || continue
      echo "applying ${p##*/}" >&2
      patch -d "$dir" -p1 --forward <"$p" >&2
    done
  fi
  printf '%s' "$dir"
}
