// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Started, startLogged, waitFor } from "./desktop-process";
import { copyFile, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { SMOKE_DIR } from "./smoke-build";
import { join } from "node:path/posix";
import { spawn } from "bun";

/**
 * The processes of one desktop session: the mock portal and the headless compositor, and the
 * directories they and the checks use.
 */

/** The compositors the checks run under: weston offers no `xdg-decoration`, sway does. */
export type Compositor = "weston" | "sway";

const NONE = 0;
const SWAY_SOCKET = /^wayland-\d+$/u;
const PRIVATE_DIR = 0o700;
/** The colour scheme the portal starts with, in the portal's numbering: 1 prefers dark. */
const PREFER_DARK = 1;
/** Sway's configuration: no Xwayland, which the checks do not use and the job does not install. */
const SWAY_CONFIG = "xwayland disable\n";
/** The fontconfig file the fonts check reads as the user's own. */
const FONTS_CONF = join(SMOKE_DIR, "desktop", "fonts.conf");

/** Whether `path` is a Unix socket. */
const isSocket = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isSocket();
  } catch {
    return false;
  }
};

/**
 * Whether the mock portal answers: the FileChooser `version` property Qt's portal theme asks for
 * when it starts. `dbus-send` comes with `dbus-daemon`, which depends on it.
 */
const portalAnswers = async (): Promise<boolean> => {
  const child = spawn({
    cmd: [
      "dbus-send",
      "--session",
      "--print-reply",
      "--dest=org.freedesktop.portal.Desktop",
      "/org/freedesktop/portal/desktop",
      "org.freedesktop.DBus.Properties.Get",
      "string:org.freedesktop.portal.FileChooser",
      "string:version",
    ],
    stderr: "ignore",
    stdout: "ignore",
  });
  return (await child.exited) === NONE;
};

/**
 * Starts the mock portal, which starts with the dark colour scheme, and waits until it answers:
 * Qt's portal theme asks it questions as it starts.
 */
export const startPortal = async (dir: string): Promise<Started> => {
  const template = join(SMOKE_DIR, "desktop", "mock_portal.py");
  const parameters = JSON.stringify({ "color-scheme": PREFER_DARK });
  const started = startLogged(
    {
      cmd: ["python3", "-I", "-m", "dbusmock", "--template", template, "-p", parameters],
      extra: {},
      name: "the mock portal",
    },
    join(dir, "portal.log"),
  );
  await waitFor(portalAnswers, "the mock portal did not answer on the session bus", started);
  return started;
};

/** A compositor that is running, and the name of its Wayland socket. */
export interface Shown {
  readonly started: Started;
  readonly display: string;
}

/** The session's directories: the compositor's runtime directory and the user's configuration. */
export interface SessionDirs {
  readonly root: string;
  readonly runtime: string;
  readonly config: string;
}

const startWeston = async (dirs: SessionDirs): Promise<Shown> => {
  const display = "zganda-0";
  const started = startLogged(
    {
      cmd: ["weston", "--backend=headless", `--socket=${display}`],
      extra: { XDG_RUNTIME_DIR: dirs.runtime },
      name: "weston",
    },
    join(dirs.root, "weston.log"),
  );
  const socket = join(dirs.runtime, display);
  const ready = async (): Promise<boolean> => {
    const found = await isSocket(socket);
    return found;
  };
  await waitFor(ready, `weston made no socket ${socket}`, started);
  return { display, started };
};

/** The Wayland sockets in a directory. */
const socketsIn = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir);
  const names = entries.filter((name) => SWAY_SOCKET.test(name));
  const sockets = await Promise.all(
    names.map(async (name) => {
      const socket = await isSocket(join(dir, name));
      return socket;
    }),
  );
  return names.filter((_name, index) => sockets[index] === true);
};

const startSway = async (dirs: SessionDirs): Promise<Shown> => {
  const config = join(dirs.root, "sway.config");
  await writeFile(config, SWAY_CONFIG);
  const started = startLogged(
    {
      cmd: ["sway", "--config", config],
      extra: { WLR_BACKENDS: "headless", WLR_RENDERER: "pixman", XDG_RUNTIME_DIR: dirs.runtime },
      name: "sway",
    },
    join(dirs.root, "sway.log"),
  );
  // The runtime directory is the session's own, so the one Wayland socket in it is sway's.
  const ready = async (): Promise<boolean> => {
    const sockets = await socketsIn(dirs.runtime);
    return sockets.length > NONE;
  };
  await waitFor(ready, `sway made no Wayland socket in ${dirs.runtime}`, started);
  const [display = ""] = await socketsIn(dirs.runtime);
  return { display, started };
};

/**
 * Starts the compositor headless, and returns it once its socket is there. Clients that connect
 * before the compositor's event loop runs wait in the socket's queue, so the socket is the signal
 * that the compositor can be used.
 */
export const startCompositor = async (
  compositor: Compositor,
  dirs: SessionDirs,
): Promise<Shown> => {
  if (compositor === "weston") {
    const shown = await startWeston(dirs);
    return shown;
  }
  const shown = await startSway(dirs);
  return shown;
};

/** Makes the session's directories under `root`, the user's fontconfig file among them. */
export const makeSessionDirs = async (root: string): Promise<SessionDirs> => {
  const runtime = join(root, "runtime");
  const config = join(root, "config");
  await mkdir(runtime, { mode: PRIVATE_DIR });
  await mkdir(join(config, "fontconfig"), { recursive: true });
  await copyFile(FONTS_CONF, join(config, "fontconfig", "fonts.conf"));
  return { config, root, runtime };
};
