// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>
import { aptVersionsOf, readAptProbe } from "../src/apt-probe";
import { readEnvironment } from "../src/environment";
const d = "spike/out/";
const env = await readEnvironment("pins");
const full = readAptProbe(await Bun.file(`${d}all.dpkg`).text(), env.apt);
console.log(
  "probe JSON bytes",
  JSON.stringify(full).length,
  "packages",
  Object.keys(full.packages).length,
);
let bad = 0;
for (const l of ["toolchain", "base", "icu", "media", "qt-tools", "qt", "qtpdf", "kde"]) {
  const own = env.apt.filter((a) => a.jobs.includes(l as never)).map((a) => a.name);
  const narrow = readAptProbe(
    await Bun.file(`${d}${l}.dpkg`).text(),
    env.apt.filter((a) => own.includes(a.name)),
  );
  const a = aptVersionsOf(full, own);
  const b = aptVersionsOf(narrow, own);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
  bad += keys.length;
  console.log(
    l,
    Object.keys(a).length,
    keys.length > 0 ? keys.map((k) => `${k}: full=${a[k]} narrow=${b[k]}`).join("; ") : "same",
  );
}
process.exitCode = bad > 0 ? 1 : 0;
