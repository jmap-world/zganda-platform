#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>
# Installs every [[apt]] package in one container and each layer's own in another, after
# `apt-get upgrade` (UPGRADE=1) or without it, and compares the closures.
set -euo pipefail
mkdir -p spike/out
IMG=$(bun spike/lists.ts)
FMT=$(bun -e 'import {DPKG_QUERY_FORMAT} from "./src/apt-probe"; process.stdout.write(DPKG_QUERY_FORMAT)')
for l in all toolchain base icu media qt-tools qt qtpdf kde; do
  docker run --rm -v "$PWD/spike/out":/w -e FMT="$FMT" -e L="$l" -e UPGRADE="${UPGRADE:-1}" "$IMG" bash -c '
    set -e; export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    if [ "$UPGRADE" = 1 ]; then apt-get upgrade -y -qq --no-install-recommends >/dev/null; fi
    apt-get install -y -qq --no-install-recommends $(cat /w/$L.list) >/dev/null
    dpkg-query -W -f "$FMT" > /w/$L.dpkg' &
done
wait
bun spike/cmp.ts
