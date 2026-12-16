// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type CheckRun, runChecks } from "./desktop-checks";
import {
  type Compositor,
  type SessionDirs,
  type Shown,
  makeSessionDirs,
  startCompositor,
  startPortal,
} from "./desktop-session";
import { PLATFORMS, type Variant, variantById } from "../platform";
import { RefusalError, inOrder, messageOf } from "../lib";
import { type Started, cleanEnv, logsOf, stopAll } from "./desktop-process";
import { mkdtemp, rm } from "node:fs/promises";
import { programPath, targetDirOf } from "./build";
import { join } from "node:path/posix";
import { parseArgs } from "node:util";
import process from "node:process";
import { programEnvOf } from "./smoke";
import { spawn } from "bun";
import { tmpdir } from "node:os";

/**
 * The smoke program's Linux desktop checks: the program built by `bun src/smoke/smoke.ts run`, run
 * again under a headless Wayland compositor, in a private D-Bus session with a mock
 * xdg-desktop-portal, once for each desktop name and compositor. `run` starts one
 * `dbus-run-session` for each pair, which runs `session` inside it.
 */

const USAGE = [
  "usage: bun src/smoke/desktop.ts run --variant <id> --platform-dir <dir>",
  "       bun src/smoke/desktop.ts session --variant <id> --platform-dir <dir> --desktop <name> --compositor <weston|sway>",
].join("\n");
const FIRST_ARGUMENT = 2;
const FAILURE = 1;
const NONE = 0;
const COMPOSITORS: readonly Compositor[] = ["weston", "sway"];

/** The desktop names Qt and the program choose by, as `XDG_CURRENT_DESKTOP` holds them. */
const DESKTOPS: readonly string[] = ["KDE", "GNOME", "COSMIC", "sway"];

/** What Qt should choose on a desktop: its platform theme and the decoration qtwayland draws. */
export interface ExpectedDesktop {
  readonly theme: string;
  readonly decoration: string;
}

/**
 * The platform theme and decoration a desktop gets. On KDE, Qt chooses plasma-integration's
 * theme by itself. Everywhere else the program asks for Qt's portal theme, as zganda does,
 * unless the user named a theme. A compositor with `xdg-decoration` draws the decorations
 * itself, so qtwayland draws none; without it qtwayland draws its own, `adwaita` on GNOME and
 * `bradient` elsewhere.
 */
export const expectedDesktop = (desktop: string, compositor: Compositor): ExpectedDesktop => {
  let theme = "xdgdesktopportal";
  if (desktop === "KDE") {
    theme = "kde";
  }
  let decoration = "bradient";
  if (compositor === "sway") {
    decoration = "none";
  } else if (desktop === "GNOME") {
    decoration = "adwaita";
  }
  return { decoration, theme };
};

/** The checks every desktop runs. */
const COMMON_CHECKS: readonly string[] = [
  "desktop-map",
  "desktop-theme",
  "desktop-decoration",
  "desktop-fonts",
  "desktop-activation",
];
/** The checks that reach the portal. */
const PORTAL_CHECKS: readonly string[] = ["desktop-dark", "desktop-file-dialog"];

/**
 * The checks a desktop runs. On KDE, plasma-integration takes the colour scheme from
 * `kdeglobals` and shows KIO's own file dialog, so neither reaches the portal.
 */
export const checksOf = (desktop: string): string[] => {
  if (desktop === "KDE") {
    return [...COMMON_CHECKS];
  }
  return [...COMMON_CHECKS, ...PORTAL_CHECKS];
};

/**
 * The reading each check must give under a compositor, where one is required. Sway offers
 * `xdg-activation-v1`, so a token must arrive there; weston does not, and its reading is only
 * shown.
 */
const requiredReadings = (desktop: string, compositor: Compositor): Record<string, string> => {
  const { decoration, theme } = expectedDesktop(desktop, compositor);
  const required: Record<string, string> = {
    "desktop-decoration": decoration,
    "desktop-theme": theme,
  };
  if (compositor === "sway") {
    required["desktop-activation"] = "token";
  }
  return required;
};

/** The variant and layers' directory both commands are given, and a session's own choice. */
interface Request {
  readonly variant: Variant;
  readonly dir: string;
  readonly desktop: string;
  readonly compositor: string;
}

const requestOf = (args: readonly string[]): Request => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      compositor: { type: "string" },
      desktop: { type: "string" },
      "platform-dir": { type: "string" },
      variant: { type: "string" },
    },
  });
  const { compositor = "", desktop = "", variant = "", "platform-dir": dir = "" } = values;
  if (variant === "" || dir === "") {
    throw new RefusalError(USAGE);
  }
  const found = variantById(variant);
  if (PLATFORMS[found.platform].os !== "linux") {
    throw new RefusalError(`the desktop checks run on Linux alone, not on ${variant}`);
  }
  return { compositor, desktop, dir, variant: found };
};

const isCompositor = (name: string): name is Compositor =>
  COMPOSITORS.some((compositor) => compositor === name);

/** What a check reads besides the program's own environment: the session it runs in. */
const checkEnvOf = (request: Request, dirs: SessionDirs, shown: Shown): Record<string, string> =>
  Object.assign(cleanEnv(), programEnvOf(request.variant, request.dir), {
    QT_QPA_PLATFORM: "wayland",
    WAYLAND_DISPLAY: shown.display,
    XDG_CONFIG_HOME: dirs.config,
    XDG_CURRENT_DESKTOP: request.desktop,
    XDG_RUNTIME_DIR: dirs.runtime,
  });

/** The program, the environment of a session's checks, and the readings they must give. */
const checkRunOf = (
  request: Request,
  compositor: Compositor,
  env: Readonly<Record<string, string>>,
): CheckRun => ({
  env,
  named: `${request.desktop}, ${compositor}`,
  program: programPath(request.variant, targetDirOf(request.variant)),
  required: requiredReadings(request.desktop, compositor),
});

/**
 * Starts the mock portal, then the compositor, and gives each to `keep` once it is ready, so that
 * the caller ends whatever is running when a later step fails. A process that fails to become
 * ready is stopped by its own start.
 */
const startSession = async (
  compositor: Compositor,
  dirs: SessionDirs,
  keep: (started: Started) => void,
): Promise<Shown> => {
  keep(await startPortal(dirs.root));
  const shown = await startCompositor(compositor, dirs);
  keep(shown.started);
  return shown;
};

/**
 * Runs the checks with the mock portal started first, since Qt's portal theme asks it questions
 * as it starts, then the compositor; ends both, and refuses any failure with their output.
 */
const checkInSession = async (
  request: Request,
  compositor: Compositor,
  root: string,
): Promise<void> => {
  const started: Started[] = [];
  try {
    const dirs = await makeSessionDirs(root);
    const shown = await startSession(compositor, dirs, (each) => {
      started.push(each);
    });
    const run = checkRunOf(request, compositor, checkEnvOf(request, dirs, shown));
    const failed = await runChecks(run, checksOf(request.desktop));
    if (failed.length > NONE) {
      throw new RefusalError(
        `${String(failed.length)} checks failed (${run.named})\n${await logsOf(started)}`,
      );
    }
  } finally {
    await stopAll(started);
  }
};

/** Runs every check of one desktop under one compositor, inside a `dbus-run-session`. */
const sessionCommand = async (args: readonly string[]): Promise<string> => {
  const request = requestOf(args);
  const { compositor, desktop } = request;
  if (desktop === "" || !isCompositor(compositor)) {
    throw new RefusalError(USAGE);
  }
  const root = await mkdtemp(join(tmpdir(), "zganda-desktop-"));
  try {
    await checkInSession(request, compositor, root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
  return `desktop: every check passed (${desktop}, ${compositor})`;
};

/** A desktop under a compositor, which one session checks. */
interface Pair {
  readonly desktop: string;
  readonly compositor: Compositor;
}

/** Runs `session` for a pair in a private D-Bus session of its own; returns whether it passed. */
const runSession = async (request: Request, pair: Pair): Promise<boolean> => {
  const child = spawn({
    cmd: [
      "dbus-run-session",
      "--",
      process.execPath,
      import.meta.path,
      "session",
      "--variant",
      request.variant.id,
      "--platform-dir",
      request.dir,
      "--desktop",
      pair.desktop,
      "--compositor",
      pair.compositor,
    ],
    stderr: "inherit",
    stdout: "inherit",
  });
  return (await child.exited) === NONE;
};

/** Runs every desktop under every compositor, each in its own session, and refuses any failure. */
const runCommand = async (args: readonly string[]): Promise<string> => {
  const request = requestOf(args);
  const pairs = COMPOSITORS.flatMap((compositor) =>
    DESKTOPS.map((desktop): Pair => ({ compositor, desktop })),
  );
  const failed: string[] = [];
  const sessions = inOrder(pairs, async (pair) => ({
    pair,
    passed: await runSession(request, pair),
  }));
  for await (const { pair, passed } of sessions) {
    if (!passed) {
      failed.push(`${pair.desktop} under ${pair.compositor}`);
    }
  }
  if (failed.length > NONE) {
    throw new RefusalError(`the desktop checks failed for ${failed.join(", ")}`);
  }
  return `desktop: every check passed in ${String(pairs.length)} sessions on ${request.variant.id}`;
};

const COMMANDS: Readonly<Record<string, (args: readonly string[]) => Promise<string>>> = {
  run: runCommand,
  session: sessionCommand,
};

if (import.meta.main) {
  try {
    const [name = "", ...rest] = process.argv.slice(FIRST_ARGUMENT);
    const { [name]: command } = COMMANDS;
    if (!command) {
      throw new RefusalError(USAGE);
    }
    process.stdout.write(`${await command(rest)}\n`);
  } catch (error) {
    process.stderr.write(`desktop: ${messageOf(error)}\n`);
    process.exitCode = FAILURE;
  }
}
