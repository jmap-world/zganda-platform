// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "../lib";
import { join } from "node:path/posix";

/**
 * The runtimes' own options: static archives only, fast hardening, no tests or modules. Of
 * compiler-rt only the builtins are built: the release's archive is compiled without the
 * control-flow marks, and lld leaves the mark off any program that links one of its objects. The
 * start and end objects are built by the toolchain layer's hook, and the sanitizers stay the
 * release's.
 */
export const RUNTIME_OPTIONS = [
  "-DLLVM_ENABLE_RUNTIMES=compiler-rt;libcxx;libcxxabi;libunwind",
  "-DCOMPILER_RT_BUILD_BUILTINS=ON",
  "-DCOMPILER_RT_BUILD_CRT=OFF",
  "-DCOMPILER_RT_BUILD_SANITIZERS=OFF",
  "-DCOMPILER_RT_BUILD_XRAY=OFF",
  "-DCOMPILER_RT_BUILD_LIBFUZZER=OFF",
  "-DCOMPILER_RT_BUILD_PROFILE=OFF",
  "-DCOMPILER_RT_BUILD_CTX_PROFILE=OFF",
  "-DCOMPILER_RT_BUILD_MEMPROF=OFF",
  "-DCOMPILER_RT_BUILD_ORC=OFF",
  "-DCOMPILER_RT_BUILD_GWP_ASAN=OFF",
  "-DCOMPILER_RT_INCLUDE_TESTS=OFF",
  "-DCOMPILER_RT_DEFAULT_TARGET_ONLY=ON",
  "-DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=ON",
  "-DLLVM_INCLUDE_TESTS=OFF",
  "-DLLVM_INCLUDE_DOCS=OFF",
  "-DLIBCXX_ENABLE_SHARED=OFF",
  "-DLIBCXXABI_ENABLE_SHARED=OFF",
  "-DLIBUNWIND_ENABLE_SHARED=OFF",
  "-DLIBCXX_HARDENING_MODE=fast",
  "-DLIBCXX_USE_COMPILER_RT=ON",
  "-DLIBCXXABI_USE_COMPILER_RT=ON",
  "-DLIBUNWIND_USE_COMPILER_RT=ON",
  "-DLIBCXXABI_USE_LLVM_UNWINDER=ON",
  "-DLIBCXX_INCLUDE_TESTS=OFF",
  "-DLIBCXX_INCLUDE_BENCHMARKS=OFF",
  "-DLIBCXXABI_INCLUDE_TESTS=OFF",
  "-DLIBUNWIND_INCLUDE_TESTS=OFF",
  "-DLIBCXX_INSTALL_MODULES=OFF",
];

const MAJOR = /^\d+/u;
const MATCH = 0;

/**
 * The resource directory of clang relative to the toolchain, `lib/clang/<major version>`, where
 * clang looks for compiler-rt. Built beside the other runtimes, outside a build of LLVM,
 * compiler-rt does not know it and must be told.
 */
export const resourceDirOf = (version: string): string => {
  const found = MAJOR.exec(version);
  if (found === null) {
    throw new RefusalError(`the LLVM version ${version} does not start with a major version`);
  }
  return `lib/clang/${found[MATCH]}`;
};

/**
 * Where compiler-rt builds for and installs into: the C compiler's target, without which it
 * refuses to build for the default target alone, and clang's resource directory in the toolchain,
 * absolute, since CMake would take a relative path from the directory it runs in.
 */
export const compilerRtPlace = (triple: string, toolchain: string, version: string): string[] => [
  `-DCMAKE_C_COMPILER_TARGET=${triple}`,
  `-DCOMPILER_RT_INSTALL_PATH=${join(toolchain, resourceDirOf(version))}`,
];
