// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { Toolchain } from "../src/flags";

/** The toolchain layer's programs, unpacked in `/deps`, as the qtpdf layer finds them. */
export const LLVM_TOOLCHAIN: Toolchain = {
  ar: "/deps/toolchain/bin/llvm-ar",
  cc: "/deps/toolchain/bin/clang",
  cxx: "/deps/toolchain/bin/clang++",
  nm: "/deps/toolchain/bin/llvm-nm",
  ranlib: "/deps/toolchain/bin/llvm-ranlib",
  readobj: "/deps/toolchain/bin/llvm-readobj",
  root: "/deps/toolchain",
};
