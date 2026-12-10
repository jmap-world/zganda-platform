// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { Glob, file } from "bun";
import { expect, test } from "bun:test";
import { join } from "node:path/posix";
import { readEnvironment } from "../src/pins";

const ROOT = join(import.meta.dir, "..");
/**
 * A line that names an image: `container:` or `image:`, also as a list item, the value plain or
 * quoted, with or without a comment after it.
 */
const CONTAINER_LINE =
  /^\s*(?:-\s+)?(?:container|image):\s*(?<quote>["']?)(?<image>[^\s#"']+)\k<quote>\s*(?:#.*)?$/u;
const SCANNED = [".github/workflows/*.yml", ".github/actions/*/action.yml"];
const EXPRESSION = "${{";
const AT_LEAST = 3;

/** Every image a workflow or action names literally, as `<file>: <image>`. */
const literalImages = async (): Promise<string[]> => {
  const scanned = await Promise.all(
    SCANNED.map(async (pattern) => {
      const found = await Array.fromAsync(new Glob(pattern).scan({ cwd: ROOT }));
      return found;
    }),
  );
  const paths = scanned.flat();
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

test.each([
  ["container: ubuntu:24.04@sha256:00", "ubuntu:24.04@sha256:00"],
  ["    container: ubuntu:24.04@sha256:00 # the pinned image", "ubuntu:24.04@sha256:00"],
  ["      - image: 'ubuntu:24.04@sha256:00'", "ubuntu:24.04@sha256:00"],
  ['      image: "ubuntu:22.04"  # an old one', "ubuntu:22.04"],
])("an image is read from `%s`", (line: string, image: string) => {
  const { groups: { image: read = "" } = {} } = CONTAINER_LINE.exec(line) ?? {};
  expect(read).toBe(image);
});

test("every image a workflow names is the pinned Linux container", async () => {
  const [images, env] = await Promise.all([literalImages(), readEnvironment(join(ROOT, "pins"))]);
  expect(images.length).toBeGreaterThanOrEqual(AT_LEAST);
  for (const entry of images) {
    expect(entry.slice(entry.indexOf(": ") + ": ".length)).toBe(env.linuxContainer);
  }
});
