// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type BuildContext, type Step, baseEnv, compiledOf } from "./common";
import { type Os, PLATFORMS, type PlatformId } from "../platform";
import { RefusalError, run } from "../lib";
import { basename, dirname, join } from "node:path/posix";
import { cp, lstat, mkdir, readlink, rm, symlink } from "node:fs/promises";
import { TOOLCHAIN_DIR } from "../toolchain";
import { isUniversalFile } from "../checks/binary-format";
import { sourceTopOf } from "../crt";
import { walkTree } from "../tree";

/**
 * LLVM's official release build, installed as the toolchain layer: a few of its programs, clang's
 * resource directory and, on macOS, libLTO. On Linux the C++ runtime (libc++, libc++abi and
 * libunwind) is built again from the same release's source, with the platform's hardening, since
 * the release's own carries neither control-flow marks nor the stack protector, and a program
 * that links it loses its marks. The recipe's steps are that build; the toolchain layer's hooks
 * check the release's signatures and copy its files before them.
 */

/** The programs the builds and the checks run, out of the release's `bin/`, by system. */
export const TOOLS: Readonly<Record<Os, readonly string[]>> = {
  linux: [
    "clang",
    "clang++",
    "ld.lld",
    "llvm-ar",
    "llvm-ranlib",
    "llvm-nm",
    "llvm-readobj",
    "llvm-objcopy",
    "llvm-strip",
    "llvm-symbolizer",
  ],
  macos: [
    "clang",
    "clang++",
    "lld",
    "llvm-ar",
    "llvm-ranlib",
    "llvm-nm",
    "llvm-readobj",
    "llvm-objcopy",
    "llvm-strip",
    "llvm-symbolizer",
  ],
  windows: ["llvm-readobj.exe", "llvm-nm.exe"],
};

/** The target triple of each Linux platform, the directory name of its runtime libraries. */
export const LINUX_TRIPLES: Readonly<Partial<Record<PlatformId, string>>> = {
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
};

/** The archives of the C++ runtime that the Linux build installs, in `lib/<triple>/`. */
export const RUNTIME_ARCHIVES = ["libc++.a", "libc++abi.a", "libunwind.a"] as const;

/**
 * Files of clang's resource directory the layer leaves out, by name. Scudo's shared allocator is
 * not built with the platform's hardening, and nothing here builds with `-fsanitize=scudo`.
 */
const LEFT_OUT = new Set(["libclang_rt.scudo_standalone.so"]);

const MAX_LINKS = 8;
const LAST = -1;
const ARM64 = "arm64";
const WORDS = /\s+/u;

/** The target triple of a Linux platform, or a refusal for another. */
export const tripleOf = (platform: PlatformId): string => {
  const { [platform]: triple } = LINUX_TRIPLES;
  if (typeof triple !== "string") {
    throw new RefusalError(`${platform} builds no C++ runtime of its own: only Linux does`);
  }
  return triple;
};

/** Where the toolchain layer's hooks unpack the llvm-project source, beside the build tree. */
export const projectSourceOf = (ctx: BuildContext): string =>
  join(dirname(ctx.build), "project", sourceTopOf(ctx.component));

/** What a symbolic link names, or "" for any other entry. */
const linkTarget = async (path: string): Promise<string> => {
  const entry = await lstat(path);
  if (!entry.isSymbolicLink()) {
    return "";
  }
  const target = await readlink(path);
  return target;
};

/** Where the programs of `bin/` are copied from and to, and which are copied. */
interface ToolCopy {
  readonly from: string;
  readonly to: string;
  readonly copied: readonly string[];
}

/**
 * Copies the program first in `chain` into the layer. A symbolic link whose chain reaches
 * another program that is copied stays a link to it, as `clang++` to `clang`; any other entry is
 * copied as the file its chain ends at, as `clang`, which is a link to `clang-<major>`.
 */
const copyTool = async (copy: Readonly<ToolCopy>, chain: readonly string[]): Promise<void> => {
  const [name = ""] = chain;
  if (chain.length > MAX_LINKS) {
    throw new RefusalError(
      `${join(copy.from, name)} is a chain of more than ${String(MAX_LINKS)} links`,
    );
  }
  const at = join(copy.from, chain.at(LAST) ?? name);
  const target = await linkTarget(at);
  if (target === "" || target.includes("/")) {
    await cp(at, join(copy.to, name), { dereference: true });
  } else if (target !== name && copy.copied.includes(target)) {
    await symlink(target, join(copy.to, name));
  } else {
    await copyTool(copy, [...chain, target]);
  }
};

/** Copies the system's programs out of the release's `bin/` into the layer's. */
const installTools = async (release: string, root: string, os: Os): Promise<void> => {
  const to = join(root, "bin");
  await mkdir(to, { recursive: true });
  const tools = TOOLS[os];
  const copy = { copied: tools, from: join(release, "bin"), to };
  await Promise.all(
    tools.map(async (name) => {
      await copyTool(copy, [name]);
    }),
  );
};

/**
 * Reduces every universal Mach-O file under `dir` to its arm64 part, with the release's own
 * `llvm-lipo`, and deletes one that has none. The macOS release ships some of clang's runtimes
 * for several architectures; the layer is for arm64 alone, and the hardening checks read one
 * architecture per file.
 */
const thinUniversal = async (lipo: string, dir: string): Promise<void> => {
  const entries = await walkTree(dir);
  await Promise.all(
    entries
      .filter((entry) => entry.kind === "file")
      .map(async ({ path }) => {
        const at = join(dir, path);
        if (!(await isUniversalFile(at))) {
          return;
        }
        const archs = await run([lipo, "-archs", at]);
        if (!archs.split(WORDS).includes(ARM64)) {
          await rm(at);
          return;
        }
        await run([lipo, at, "-thin", ARM64, "-output", at]);
      }),
  );
};

/** Deletes every file under `dir` whose name `LEFT_OUT` lists. */
const removeLeftOut = async (dir: string): Promise<void> => {
  const entries = await walkTree(dir);
  await Promise.all(
    entries
      .filter(({ path }) => LEFT_OUT.has(basename(path)))
      .map(async ({ path }) => {
        await rm(join(dir, path));
      }),
  );
};

/**
 * Copies the release's files the layer holds from the unpacked archive `release` into `root`: the
 * system's programs; off Windows, clang's resource directory with its sanitizer runtimes, but
 * for the files `LEFT_OUT` names; and on macOS `lib/libLTO.dylib`, which ld64 loads to read the
 * bitcode of this LLVM.
 */
export const installRelease = async (
  release: string,
  root: string,
  platform: PlatformId,
): Promise<void> => {
  const { os } = PLATFORMS[platform];
  await installTools(release, root, os);
  if (os === "windows") {
    return;
  }
  await cp(join(release, "lib", "clang"), join(root, "lib", "clang"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  await removeLeftOut(join(root, "lib", "clang"));
  if (os === "macos") {
    await cp(join(release, "lib", "libLTO.dylib"), join(root, "lib", "libLTO.dylib"), {
      dereference: true,
    });
    await thinUniversal(join(release, "bin", "llvm-lipo"), join(root, "lib", "clang"));
  }
};

/**
 * The compile flags of the C++ runtime: the variant's, without ThinLTO, since the archives must
 * hold objects that carry their marks, and with `-fPIC` in place of `-fPIE`, from CMake.
 */
export const runtimeFlags = (cflags: readonly string[]): string[] =>
  cflags.filter((flag) => !flag.startsWith("-flto") && flag !== "-fPIE");

const CONFIGS = ["RELEASE", "RELWITHDEBINFO", "DEBUG", "MINSIZEREL"] as const;
const LANGUAGES = ["C", "CXX", "ASM"] as const;
const LINKS = ["EXE", "SHARED", "MODULE"] as const;

/** The runtimes' own options: static archives only, fast hardening, no tests or modules. */
const RUNTIME_OPTIONS = [
  "-DLLVM_ENABLE_RUNTIMES=libcxx;libcxxabi;libunwind",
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

/**
 * The archive libc++ always builds and installs beside its own, which only
 * `-fexperimental-library` links, and no build here passes it: the layer leaves it out.
 */
const EXPERIMENTAL_ARCHIVE = "libc++experimental.a";

/**
 * Builds and installs the C++ runtime on Linux, from the llvm-project source the hooks unpacked,
 * with the toolchain's clang, into the toolchain's directory. CMake's per-configuration flags,
 * such as `-O3` for Release, are set empty. The compilers are taken as working without CMake's
 * test link, as LLVM's own build of its runtimes does: before libc++ exists, a C++ program
 * cannot link. libc++'s experimental archive is deleted once installed. On macOS and Windows
 * the layer holds the release's files alone.
 */
export const llvmRelease = (ctx: BuildContext): Step[] => {
  const compiled = compiledOf(ctx, "llvm-release");
  const { flags, toolchain, variant } = compiled;
  if (PLATFORMS[variant.platform].os !== "linux") {
    return [];
  }
  const env = baseEnv(ctx, compiled);
  const compile = runtimeFlags(flags.cflags).join(" ");
  const { build } = ctx;
  const configure = [
    "cmake",
    "-S",
    join(projectSourceOf(ctx), "runtimes"),
    "-B",
    build,
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    ...CONFIGS.flatMap((config) =>
      LANGUAGES.map((language) => `-DCMAKE_${language}_FLAGS_${config}=`),
    ),
    ...LANGUAGES.map((language) => `-DCMAKE_${language}_FLAGS=${compile}`),
    ...LANGUAGES.map((language) => `-DCMAKE_${language}_COMPILER_WORKS=ON`),
    ...LINKS.map((link) => `-DCMAKE_${link}_LINKER_FLAGS=-fuse-ld=lld`),
    `-DCMAKE_INSTALL_PREFIX=${join(ctx.prefix, TOOLCHAIN_DIR)}`,
    `-DCMAKE_C_COMPILER=${toolchain.cc}`,
    `-DCMAKE_CXX_COMPILER=${toolchain.cxx}`,
    `-DCMAKE_AR=${toolchain.ar}`,
    `-DCMAKE_RANLIB=${toolchain.ranlib}`,
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    `-DLLVM_DEFAULT_TARGET_TRIPLE=${tripleOf(variant.platform)}`,
    ...RUNTIME_OPTIONS,
  ];
  return [
    { cmd: configure, cwd: build, env },
    { cmd: ["cmake", "--build", build, "--parallel", String(ctx.jobs)], cwd: build, env },
    { cmd: ["cmake", "--install", build], cwd: build, env },
    {
      cmd: [
        "cmake",
        "-E",
        "rm",
        join(ctx.prefix, TOOLCHAIN_DIR, "lib", tripleOf(variant.platform), EXPERIMENTAL_ARCHIVE),
      ],
      cwd: build,
      env,
    },
  ];
};
