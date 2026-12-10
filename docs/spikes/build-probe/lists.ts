// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>
import { readEnvironment } from "../src/environment";
const env = await readEnvironment("pins");
const out: Record<string, string[]> = { all: env.apt.map((a) => a.name) };
for (const l of ["toolchain", "base", "icu", "media", "qt-tools", "qt", "qtpdf", "kde"]) {
  out[l] = env.apt.filter((a) => a.jobs.includes(l as never)).map((a) => a.name);
}
for (const [k, v] of Object.entries(out))
  await Bun.write(`spike/out/${k}.list`, `${v.join(" ")}\n`);
console.log(env.linuxContainer);
