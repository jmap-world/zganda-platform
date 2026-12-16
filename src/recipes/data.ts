// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { BuildContext, Step } from "./common";
import { URL, fileURLToPath } from "node:url";
import type { LayerName } from "../pins";
import { RefusalError } from "../lib";
import process from "node:process";

/** The installer, by this module's own place: the steps run in the build directory. */
const INSTALLER = fileURLToPath(new URL("../data-install.ts", import.meta.url));

/** Where the files of a data layer go, and the manifest that lists them, below the prefix. */
interface DataLayer {
  readonly directory: string;
  readonly licenses: string;
  readonly manifest: string;
}

/**
 * The data layers. The manifests sit under one directory of the platform's own, so that a
 * program finds the files of each layer, with their components, in the same place.
 */
const DATA_LAYERS: Readonly<Partial<Record<LayerName, DataLayer>>> = {
  dictionaries: {
    directory: "share/hunspell",
    licenses: "share/zganda-platform/licenses",
    manifest: "share/zganda-platform/dictionaries.json",
  },
  fonts: {
    directory: "share/fonts/noto",
    licenses: "share/zganda-platform/licenses",
    manifest: "share/zganda-platform/fonts.json",
  },
};

/**
 * Copies the files of a component that fetches data, selected by its `options`, into the prefix,
 * and lists them in the layer's manifest. Nothing is compiled, so the context needs no variant,
 * flags or toolchain.
 */
export const dataRecipe = (ctx: BuildContext): Step[] => {
  const { component, layer, prefix, source } = ctx;
  const { [layer]: where } = DATA_LAYERS;
  if (!where) {
    const known = Object.keys(DATA_LAYERS).join(", ");
    throw new RefusalError(
      `\`${component.name}\` is in layer \`${layer}\`, which holds no data; the data layers are ${known}`,
    );
  }
  return [
    {
      cmd: [
        process.execPath,
        INSTALLER,
        source,
        prefix,
        where.directory,
        where.licenses,
        where.manifest,
        component.name,
        ...component.options,
      ],
      cwd: ctx.build,
      env: {},
    },
  ];
};
