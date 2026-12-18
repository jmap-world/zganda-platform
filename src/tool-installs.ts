// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerName, Tool } from "./pins";
import { PLATFORMS, type PlatformId } from "./platform";
import { cmakeFence, mesonFence } from "./host-fence";
import { RefusalError } from "./lib";
import { join } from "node:path/posix";
import process from "node:process";

/**
 * How each `[[tool]]` entry of pins/environment.toml is installed: the commands, and the
 * directories and variables it gives the job's later steps. Every tool goes under a tools
 * directory of its own, outside the build prefix, so that nothing of it enters a layer's archive.
 */

/** One command of a tool's installation. */
export interface ToolStep {
  readonly cmd: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

/** How one tool is installed, and what it gives the later steps. */
export interface ToolInstall {
  readonly steps: readonly ToolStep[];
  /** Directories to put on PATH. */
  readonly path: readonly string[];
  /** Variables to set for the later steps. */
  readonly env: Readonly<Record<string, string>>;
}

/** Where one tool is installed from and to. */
export interface ToolContext {
  /** The verified download of the tool. */
  readonly archive: string;
  /** The directory every tool is installed under, absolute, with forward slashes. */
  readonly root: string;
  readonly platform: PlatformId;
  /** MSVC's `link.exe`, by full path, on Windows. */
  readonly msvcLink?: string;
}

const NONE = 0;
const MSYS2 = "msys2";
const MSYS2_PACKAGE = "msys2-";
/** The metadata files at the top of an MSYS2 package, which are not part of what it installs. */
const PACKAGE_METADATA = [".PKGINFO", ".MTREE", ".BUILDINFO", ".INSTALL"];

/** The `[[tool]]` entries a layer's job installs on a platform, in table order. */
export const toolsFor = (tools: readonly Tool[], layer: LayerName, platform: PlatformId): Tool[] =>
  tools.filter(
    (tool) => tool.jobs.includes(layer) && (tool.platforms ?? [platform]).includes(platform),
  );

export const isWindows = (platform: PlatformId): boolean => PLATFORMS[platform].os === "windows";

/**
 * The `tar` that unpacks the tools: Windows' own bsdtar, which reads zip archives too, rather than
 * the GNU tar of Git's shell, which does not; elsewhere the system's.
 */
const tarOf = (platform: PlatformId): string => {
  if (isWindows(platform)) {
    return `${(process.env["SystemRoot"] ?? "C:/Windows").replaceAll("\\", "/")}/System32/tar.exe`;
  }
  return "tar";
};

/** The options that make `tar` read an archive. */
const readOf = (archive: string): string[] => ["-x", "-f", archive];

const fresh = (dir: string): ToolStep[] => [
  { cmd: ["cmake", "-E", "rm", "-rf", dir] },
  { cmd: ["cmake", "-E", "make_directory", dir] },
];

/** Unpacks an archive's one top-level directory as `dest`. */
const unpackInto = (context: ToolContext, dest: string): ToolStep[] => [
  ...fresh(dest),
  {
    cmd: [
      tarOf(context.platform),
      ...readOf(context.archive),
      "-C",
      dest,
      "--strip-components",
      "1",
    ],
  },
];

/**
 * The C compiler a tool is built with: MSVC's, which vcvarsall put on PATH, or Xcode's clang. On
 * Windows the linker is named by full path: Git's shell puts its own `link.exe` first on PATH.
 */
const compilerEnv = (context: ToolContext): Record<string, string> => {
  if (!isWindows(context.platform)) {
    return { CC: "clang" };
  }
  if (typeof context.msvcLink !== "string") {
    throw new RefusalError("MSVC's link.exe was not found: run vcvarsall.bat <x64|arm64> first");
  }
  return { CC: "cl", CC_LD: context.msvcLink };
};

/** The name of a program on a platform. */
const programName = (name: string, platform: PlatformId): string => {
  if (isWindows(platform)) {
    return `${name}.exe`;
  }
  return name;
};

/**
 * The pkgconf program, built with Meson as a static program, and copied as `pkg-config`, the name build
 * systems look for.
 */
const pkgconf = (context: ToolContext): ToolInstall => {
  const work = join(context.root, ".work", "pkgconf");
  const prefix = join(context.root, "pkgconf");
  const env = compilerEnv(context);
  const bin = join(prefix, "bin");
  const program = (name: string): string => join(bin, programName(name, context.platform));
  return {
    env: {},
    path: [bin],
    steps: [
      ...unpackInto(context, join(work, "source")),
      {
        cmd: [
          "meson",
          "setup",
          join(work, "build"),
          join(work, "source"),
          `--prefix=${prefix}`,
          "--buildtype=release",
          "--default-library=static",
          ...mesonFence(PLATFORMS[context.platform].os),
        ],
        env,
      },
      { cmd: ["meson", "compile", "-C", join(work, "build")], env },
      { cmd: ["meson", "install", "-C", join(work, "build")], env },
      { cmd: ["cmake", "-E", "copy", program("pkgconf"), program("pkg-config")] },
      { cmd: ["cmake", "-E", "rm", "-rf", work] },
    ],
  };
};

/** The zstd program, built with CMake from the base layer's zstd source, without its tests. */
const zstd = (context: ToolContext): ToolInstall => {
  const work = join(context.root, ".work", "zstd");
  const prefix = join(context.root, "zstd");
  const env = compilerEnv(context);
  return {
    env: {},
    path: [join(prefix, "bin")],
    steps: [
      ...unpackInto(context, join(work, "source")),
      {
        cmd: [
          "cmake",
          "-S",
          join(work, "source"),
          "-B",
          join(work, "build"),
          "-G",
          "Ninja",
          ...cmakeFence(PLATFORMS[context.platform].os),
          "-DCMAKE_BUILD_TYPE=Release",
          `-DCMAKE_INSTALL_PREFIX=${prefix}`,
          "-DZSTD_BUILD_PROGRAMS=ON",
          "-DZSTD_BUILD_SHARED=OFF",
          "-DZSTD_BUILD_TESTS=OFF",
        ],
        env,
      },
      { cmd: ["cmake", "--build", join(work, "build")], env },
      { cmd: ["cmake", "--install", join(work, "build")] },
      { cmd: ["cmake", "-E", "rm", "-rf", work] },
    ],
  };
};

/** A prebuilt tool whose archive holds its programs in one top-level directory. */
const prebuilt =
  (name: string) =>
  (context: ToolContext): ToolInstall => {
    const dest = join(context.root, name);
    return { env: {}, path: [dest], steps: unpackInto(context, dest) };
  };

/** Where MSYS2's base unpacks under the tools root. */
export const msys2Root = (root: string): string => join(root, MSYS2, "msys64");

/**
 * The variables that name MSYS2's place and the gettext programs its base holds, a dependency of
 * its pacman. `msgfmt` and `msgmerge` run only at build time, to compile and merge message
 * catalogues; a build finds them by these variables, and they are never packed into a layer.
 */
export const msys2Env = (
  root: string,
): { readonly MSGFMT: string; readonly MSGMERGE: string; readonly MSYS2_ROOT: string } => {
  const dir = msys2Root(root);
  return {
    MSGFMT: join(dir, "usr", "bin", "msgfmt.exe"),
    MSGMERGE: join(dir, "usr", "bin", "msgmerge.exe"),
    MSYS2_ROOT: dir,
  };
};

/**
 * MSYS2's base archive, whose one directory is `msys64`. It is not put on PATH: its shell and
 * tools would replace Git's and Windows' own for every later step. Recipes run its programs from
 * `MSYS2_ROOT`.
 */
const msys2 = (context: ToolContext): ToolInstall => ({
  env: msys2Env(context.root),
  path: [],
  steps: [
    ...fresh(join(context.root, MSYS2)),
    {
      cmd: [tarOf(context.platform), ...readOf(context.archive), "-C", join(context.root, MSYS2)],
    },
  ],
});

/**
 * The options that make `tar` read an MSYS2 package, which zstd compresses. The zstd is MSYS2's
 * own, from the base installed before any package, by its path: a build step's PATH holds no zstd
 * of the runner's.
 */
const readPackageOf = (archive: string, root: string): string[] => [
  "--use-compress-program",
  `${join(msys2Root(root), "usr", "bin", "zstd.exe")} -d`,
  ...readOf(archive),
];

/** An MSYS2 package, unpacked over the base, without its metadata files. */
const msys2Package = (context: ToolContext): ToolInstall => ({
  env: {},
  path: [],
  steps: [
    {
      cmd: [
        tarOf(context.platform),
        ...readPackageOf(context.archive, context.root),
        "-C",
        msys2Root(context.root),
        ...PACKAGE_METADATA.flatMap((name) => ["--exclude", name]),
      ],
    },
  ],
});

const INSTALLERS: Readonly<Record<string, (context: ToolContext) => ToolInstall>> = {
  "gas-preprocessor": prebuilt("gas-preprocessor"),
  msys2,
  nasm: prebuilt("nasm"),
  pkgconf,
  zstd,
};

/** How a tool is installed; a tool with no installer is refused. */
export const installOf = (tool: Readonly<Tool>, context: ToolContext): ToolInstall => {
  if (tool.name.startsWith(MSYS2_PACKAGE)) {
    return msys2Package(context);
  }
  const { [tool.name]: installer } = INSTALLERS;
  if (!installer) {
    throw new RefusalError(
      `\`[[tool]]\` \`${tool.name}\` has no installer; the installers are ${[...Object.keys(INSTALLERS), `${MSYS2_PACKAGE}<package>`].join(", ")}`,
    );
  }
  return installer(context);
};

/** Refuses an MSYS2 package that is not installed after MSYS2's base. */
export const checkOrder = (tools: readonly Tool[]): void => {
  const names = tools.map((tool) => tool.name);
  const base = names.indexOf(MSYS2);
  const early = names.filter(
    (name, index) => name.startsWith(MSYS2_PACKAGE) && (base < NONE || index < base),
  );
  if (early.length > NONE) {
    throw new RefusalError(
      `${early.join(", ")} must come after \`${MSYS2}\` in pins/environment.toml: they are installed over its base`,
    );
  }
};
