// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError, eachInOrder } from "./lib";
import { basename, dirname, extname, join } from "node:path/posix";
import { isWindows, msys2Env, msys2Root } from "./tool-installs";
import type { PlatformId } from "./platform";
import type { Tool } from "./pins";

/**
 * What an installed `[[tool]]` must leave on the machine, and the check that a build runs on
 * exactly that: a layer's identity holds each tool's version, so a build must not find another
 * copy of the same program first.
 */

/** A file a tool installs, and whether a build finds it on PATH or by its full path. */
export interface ToolFile {
  readonly file: string;
  readonly onPath: boolean;
}

/** What one tool leaves: its files, and the variables that name where it is. */
export interface ToolProvides {
  readonly files: readonly ToolFile[];
  readonly env: Readonly<Record<string, string>>;
}

/** Where tools are installed, and for which platform. */
export interface ToolPlace {
  readonly root: string;
  readonly platform: PlatformId;
}

/** What a check reads of the machine. */
export interface HostView {
  /** The directories of PATH, in order. */
  readonly path: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exists: (file: string) => Promise<boolean>;
}

const MSYS2_PACKAGE = "msys2-";
/** The program that shows an MSYS2 package is installed, by package. */
const MSYS2_PROGRAMS: Readonly<Record<string, string>> = {
  diffutils: "cmp",
  make: "make",
  perl: "perl",
};

const exe = (name: string, platform: PlatformId): string => {
  if (isWindows(platform)) {
    return `${name}.exe`;
  }
  return name;
};

/** A program of an MSYS2 package, under the MSYS2 that the tools in `root` hold. */
export const msys2Program = (root: string, program: string): string =>
  join(msys2Root(root), "usr", "bin", `${program}.exe`);

/** The script of gas-preprocessor, under the tools in `root`. */
export const gasPreprocessorScript = (root: string): string =>
  join(root, "gas-preprocessor", "gas-preprocessor.pl");

const onPath = (file: string): ToolFile => ({ file, onPath: true });
const byPath = (file: string): ToolFile => ({ file, onPath: false });

const PROVIDES: Readonly<Record<string, (place: ToolPlace) => ToolProvides>> = {
  "gas-preprocessor": (place) => ({
    env: {},
    files: [onPath(gasPreprocessorScript(place.root))],
  }),
  msys2: (place) => {
    const env = msys2Env(place.root);
    return {
      env,
      files: [join(msys2Root(place.root), "usr", "bin", "bash.exe"), env.MSGFMT, env.MSGMERGE].map(
        (file) => byPath(file),
      ),
    };
  },
  nasm: (place) => ({
    env: {},
    files: [onPath(join(place.root, "nasm", exe("nasm", place.platform)))],
  }),
  pkgconf: (place) => ({
    env: {},
    files: ["pkgconf", "pkg-config"].map((name) =>
      onPath(join(place.root, "pkgconf", "bin", exe(name, place.platform))),
    ),
  }),
  zstd: (place) => ({
    env: {},
    files: [onPath(join(place.root, "zstd", "bin", exe("zstd", place.platform)))],
  }),
};

/** What an MSYS2 package leaves: one program under MSYS2's `usr/bin`. */
const msys2PackageProvides = (name: string, place: ToolPlace): ToolProvides => {
  const { [name.slice(MSYS2_PACKAGE.length)]: program } = MSYS2_PROGRAMS;
  if (typeof program !== "string") {
    throw new RefusalError(
      `\`[[tool]]\` \`${name}\` has no program to check; the MSYS2 packages known are ${Object.keys(MSYS2_PROGRAMS).join(", ")}`,
    );
  }
  return { env: {}, files: [byPath(msys2Program(place.root, program))] };
};

/** What a tool leaves once installed; a tool this file does not know is refused. */
export const providesOf = (tool: Readonly<Tool>, place: ToolPlace): ToolProvides => {
  if (tool.name.startsWith(MSYS2_PACKAGE)) {
    return msys2PackageProvides(tool.name, place);
  }
  const { [tool.name]: provides } = PROVIDES;
  if (!provides) {
    throw new RefusalError(`\`[[tool]]\` \`${tool.name}\` has no files to check`);
  }
  return provides(place);
};

/** A path as a check compares it: forward slashes, and on Windows in one case. */
const sameAs = (path: string, platform: PlatformId): string => {
  const slashed = path.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (isWindows(platform)) {
    return slashed.toLowerCase();
  }
  return slashed;
};

/** The machine a check reads, and the platform whose conventions it follows. */
type Checked = Readonly<{ host: HostView; platform: PlatformId }>;

const NONE = 0;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** PATHEXT's extensions, each with its leading dot, as Windows reads it; none are empty. */
const extensionsOf = (pathext: string | undefined): string[] =>
  (pathext ?? DEFAULT_PATHEXT)
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && entry !== ".")
    .map((entry) => {
      if (entry.startsWith(".")) {
        return entry;
      }
      return `.${entry}`;
    });

/**
 * The names a command of this name can resolve to in one directory. On Windows, a command
 * without an extension runs the first file of that name plus one of PATHEXT's extensions, and a
 * command with one of PATHEXT's own may be hidden by a file that has another of them, so
 * `pkg-config.bat` hides `pkg-config.exe`; elsewhere only the name.
 */
export const namesFor = (
  name: string,
  platform: PlatformId,
  pathext: string | undefined,
): string[] => {
  if (!isWindows(platform)) {
    return [name];
  }
  const extensions = extensionsOf(pathext);
  const extension = extname(name);
  const known = extensions.some((entry) => entry.toLowerCase() === extension.toLowerCase());
  if (extension !== "" && !known) {
    return [name];
  }
  const stem = name.slice(NONE, name.length - extension.length);
  return [name, ...extensions.map((entry) => `${stem}${entry}`)];
};

/** The first directory of PATH that holds a file of this name, or "" when none does. */
const firstOnPath = async (name: string, checked: Checked): Promise<string> => {
  const names = namesFor(name, checked.platform, checked.host.env["PATHEXT"]);
  const found = await Promise.all(
    checked.host.path.map(async (dir) => {
      const here = await Promise.all(
        names.map(async (candidate) => {
          const exists = await checked.host.exists(join(dir.replaceAll("\\", "/"), candidate));
          return exists;
        }),
      );
      return here.includes(true);
    }),
  );
  return checked.host.path[found.indexOf(true)] ?? "";
};

/** Refuses a tool file that is missing, or that is not the first of its name on PATH. */
const checkFile = async (
  tool: Readonly<Tool>,
  wanted: ToolFile,
  checked: Checked,
): Promise<void> => {
  const { host } = checked;
  if (!(await host.exists(wanted.file))) {
    throw new RefusalError(
      `\`[[tool]]\` \`${tool.name}\` is not installed: ${wanted.file} is missing; run bun src/tools.ts install first`,
    );
  }
  if (!wanted.onPath) {
    return;
  }
  const first = await firstOnPath(basename(wanted.file), checked);
  if (sameAs(first, checked.platform) !== sameAs(dirname(wanted.file), checked.platform)) {
    throw new RefusalError(
      `the first ${basename(wanted.file)} on PATH is in ${first || "no directory"}, not in ${dirname(wanted.file)}, where \`[[tool]]\` \`${tool.name}\` ${tool.version} is installed`,
    );
  }
};

/**
 * Refuses a build unless every tool is installed under the tools root, each program a build finds
 * on PATH is the tool's own, and each variable that names a tool's place names it.
 */
export const checkTools = async (
  tools: readonly Tool[],
  place: ToolPlace,
  host: HostView,
): Promise<void> => {
  const checked = { host, platform: place.platform };
  await eachInOrder(tools, async (tool) => {
    const provides = providesOf(tool, place);
    await eachInOrder(provides.files, async (wanted) => {
      await checkFile(tool, wanted, checked);
    });
    for (const [name, value] of Object.entries(provides.env)) {
      if (sameAs(host.env[name] ?? "", place.platform) !== sameAs(value, place.platform)) {
        throw new RefusalError(
          `${name} is \`${host.env[name] ?? ""}\`, not ${value}, where \`[[tool]]\` \`${tool.name}\` is installed`,
        );
      }
    }
  });
};
