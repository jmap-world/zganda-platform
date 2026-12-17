// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// A processor benchmark that runs the same on every runner, with the same bun: a pure integer loop,
// timed in one process, then in as many processes at once as the runner reports cores. It tells
// the runners' processors apart from their compilers and file systems.
import { availableParallelism } from "node:os";

const ROUNDS = 1_600_000_000;

const work = (): number => {
  let x = 0x9e3779b9;
  for (let i = 0; i < ROUNDS; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x |= 0;
  }
  return x;
};

if (process.argv[2] === "child") {
  work();
  process.exit(0);
}

const timed = async (count: number): Promise<number> => {
  const start = performance.now();
  const children = Array.from({ length: count }, () =>
    Bun.spawn([process.execPath, import.meta.path, "child"], { stdout: "inherit" }),
  );
  await Promise.all(children.map((child) => child.exited));
  return (performance.now() - start) / 1000;
};

const cores = availableParallelism();
const one = await timed(1);
const all = await timed(cores);
console.log(
  `cores ${cores}: one process ${one.toFixed(2)} s, ${cores} at once ${all.toFixed(2)} s`,
);
