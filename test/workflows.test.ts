// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { Glob, file } from "bun";
import { expect, test } from "bun:test";
import { join } from "node:path/posix";
import { readEnvironment } from "../src/pins";

const ROOT = join(import.meta.dir, "..");
const CONTAINER_LINE = /^\s*(?:container|image):\s*(?<image>\S+)\s*$/u;
const EXPRESSION = "${{";
const AT_LEAST = 3;

/** Every image a workflow names literally, as `<file>: <image>`. */
const literalImages = async (): Promise<string[]> => {
  const paths = await Array.fromAsync(new Glob(".github/workflows/*.yml").scan({ cwd: ROOT }));
  const found = await Promise.all(
    paths.toSorted().map(async (path) => {
      const text = await file(join(ROOT, path)).text();
      const images: string[] = [];
      for (const line of text.split("\n")) {
        const { groups: { image = "" } = {} } = CONTAINER_LINE.exec(line) ?? {};
        if (image !== "" && !image.startsWith(EXPRESSION)) {
          images.push(`${path}: ${image}`);
        }
      }
      return images;
    }),
  );
  return found.flat();
};

test("every image a workflow names is the pinned Linux container", async () => {
  const [images, env] = await Promise.all([literalImages(), readEnvironment(join(ROOT, "pins"))]);
  expect(images.length).toBeGreaterThanOrEqual(AT_LEAST);
  for (const entry of images) {
    expect(entry.slice(entry.indexOf(": ") + ": ".length)).toBe(env.linuxContainer);
  }
});
