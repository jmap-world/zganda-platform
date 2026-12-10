// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { run } from "../lib";

/**
 * Reading binaries with `llvm-readobj`, which reads ELF, Mach-O and PE alike on every host, in its
 * default LLVM output style. That style is a tree: a line ending in `{`, or in `[` with an
 * optional note in parentheses after it, opens a node named by the text before it, a line of
 * `}` or `]` closes it, and every other line is a leaf, `Key: value` or a bare item such as a flag
 * name.
 */

export interface ReadNode {
  readonly name: string;
  /** A leaf's text after `Key: `, or the whole line of a bare item; empty for a node. */
  readonly value: string;
  readonly children: readonly ReadNode[];
}

interface OpenNode {
  readonly name: string;
  readonly value: string;
  readonly children: ReadNode[];
}

const LINE_BREAK = /\r?\n/u;
const OPENER = /^(?<name>.*?)\s*(?:\{|\[(?:\s*\([^()]*\))?)$/u;
const CLOSER = /^[}\]]$/u;
const KEY_VALUE = /^(?<key>[^:]+?):\s*(?<value>.*)$/u;
const LAST = -1;
const ROOT_ONLY = 1;
const LEAF = 0;

/** The leaf one line is: `Key: value`, or a bare item whose name and value are the line. */
const leafOf = (line: string): ReadNode => {
  const pair = KEY_VALUE.exec(line);
  if (pair === null) {
    return { children: [], name: line, value: line };
  }
  const { key = "", value = "" } = pair.groups ?? {};
  return { children: [], name: key, value };
};

/** The tree of `llvm-readobj`'s LLVM-style output, under a root with no name. */
export const parseReadobj = (text: string): ReadNode => {
  const root: OpenNode = { children: [], name: "", value: "" };
  // The open nodes, the root first.
  const stack: OpenNode[] = [root];
  const top = (): OpenNode => stack.at(LAST) ?? root;
  const close = (): void => {
    if (stack.length > ROOT_ONLY) {
      stack.pop();
    }
  };
  const open = (name: string): void => {
    const node: OpenNode = { children: [], name, value: "" };
    top().children.push(node);
    stack.push(node);
  };
  const add = (line: string): void => {
    const opened = OPENER.exec(line);
    if (CLOSER.test(line)) {
      close();
    } else if (opened === null) {
      top().children.push(leafOf(line));
    } else {
      const { name = "" } = opened.groups ?? {};
      open(name);
    }
  };
  for (const line of text.split(LINE_BREAK)) {
    if (line.trim() !== "") {
      add(line.trim());
    }
  }
  return root;
};

/** Every node or leaf of the tree named `name`, at any depth, in output order. */
export const allNamed = (node: ReadNode, name: string): ReadNode[] =>
  node.children.flatMap((child) => {
    const below = allNamed(child, name);
    if (child.name === name) {
      return [child, ...below];
    }
    return below;
  });

/** Every bare item in the tree, such as the flag names of a `Flags [` node, at any depth. */
export const items = (node: ReadNode): string[] =>
  node.children.flatMap((child) => {
    if (child.children.length === LEAF && child.name === child.value) {
      return [child.value];
    }
    return items(child);
  });

/** What `llvm-readobj` prints about a file with these options, as a tree. */
export const readobjTree = async (
  readobj: string,
  path: string,
  options: readonly string[],
): Promise<ReadNode> => {
  const printed = await run([readobj, ...options, path]);
  return parseReadobj(printed);
};
