// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { BUILD_TIMEOUT, removeRoot, requestIn } from "./build-support";
import { afterAll, expect, spyOn, test } from "bun:test";
import { BUILDS_HERE } from "./build-host";
import type { BuildRequest } from "../src/build-layer";
import { buildLayer } from "../src/build";
import process from "node:process";
import { readPins } from "../src/pins";

/** A test that builds with the host's compilers, which a Linux runner does not run. */
const buildTest = test.skipIf(!BUILDS_HERE);

afterAll(removeRoot);

/** What the layer's build wrote on stdout, as text. */
const writtenBy = async (request: Readonly<BuildRequest>): Promise<string[]> => {
  const written: string[] = [];
  const spy = spyOn(process.stdout, "write").mockImplementation(
    (...args: readonly unknown[]): boolean => {
      const [chunk] = args;
      written.push(String(chunk));
      return true;
    },
  );
  try {
    await buildLayer(request);
  } finally {
    spy.mockRestore();
  }
  return written;
};

buildTest(
  "each component's build says how long it took and how much disk it used",
  async () => {
    const request = await requestIn("measured");
    const pinned = await readPins(request.pinsDir, { forBuild: true });
    const written = await writtenBy(request);
    for (const { name } of pinned) {
      const said = new RegExp(
        `^built ${name} in \\d+ s, using \\d+ MiB of disk, with \\d+ MiB left\\n$`,
        "u",
      );
      expect(written.some((line) => said.test(line))).toBe(true);
    }
  },
  BUILD_TIMEOUT,
);
