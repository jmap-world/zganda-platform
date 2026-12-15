// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { LayerName } from "../layer-names";
import type { Os } from "../platform";

/**
 * The control-flow marks an archive's objects may lack, each in the archives named and nowhere
 * else. Every other object of every archive a layer builds carries all the marks its platform
 * wants; a program takes a mark only when every object it links has it.
 */
export interface MarkException {
  readonly layer: LayerName;
  /** The component the archives come from; its entry can go stale only in a build that holds it. */
  readonly component: string;
  readonly os: Os;
  readonly arch: "x64" | "arm64";
  /** The archives, by path relative to the prefix. */
  readonly archives: readonly string[];
  /** The features an object of these archives may lack; every other one is still required. */
  readonly features: readonly string[];
  readonly reason: string;
}

const X86INC_REASON =
  "the NASM objects take their GNU property note from x86inc.asm, which marks SHSTK and not " +
  "IBT, since its functions do not start with ENDBR64; Linux does not enforce IBT in user space";

export const MARK_EXCEPTIONS: readonly MarkException[] = [
  {
    arch: "x64",
    archives: ["lib/libavcodec.a", "lib/libavutil.a", "lib/libswresample.a", "lib/libswscale.a"],
    component: "ffmpeg",
    features: ["IBT"],
    layer: "media",
    os: "linux",
    reason: X86INC_REASON,
  },
  {
    arch: "x64",
    archives: ["lib/libdav1d.a"],
    component: "dav1d",
    features: ["IBT"],
    layer: "media",
    os: "linux",
    reason: X86INC_REASON,
  },
];

/** The layer, its components and the platform an archive check is for. */
export interface MarkScope {
  readonly layer: LayerName;
  /** The names of the components the layer was built from. */
  readonly components: readonly string[];
  readonly os: Os;
  readonly arch: "x64" | "arm64";
}

/** An object of an archive and the wanted features it lacks. */
export interface Unmarked {
  /** The archive, by path relative to the prefix. */
  readonly file: string;
  readonly member: string;
  readonly missing: readonly string[];
}

/** An excepted feature of an archive that no object of it lacks. */
export interface UnusedMark {
  readonly file: string;
  readonly feature: string;
}

const NONE = 0;

const isInScope = (exception: MarkException, where: MarkScope): boolean =>
  exception.layer === where.layer &&
  exception.os === where.os &&
  exception.arch === where.arch &&
  where.components.includes(exception.component);

/** The features the exceptions in scope let an object of `file` lack. */
const excusedIn = (
  file: string,
  where: MarkScope,
  exceptions: readonly MarkException[],
): string[] =>
  exceptions
    .filter((exception) => isInScope(exception, where) && exception.archives.includes(file))
    .flatMap((exception) => exception.features);

/**
 * The objects found, each with the features no exception excuses, and each excepted feature of an
 * archive of the build's layer, platform and components that no object of it lacks: an archive
 * that gains the mark, or is renamed or no longer built, leaves its entry behind, and the list
 * would go stale.
 */
export const splitByMarkExceptions = (
  found: readonly Unmarked[],
  where: MarkScope,
  exceptions: readonly MarkException[] = MARK_EXCEPTIONS,
): Readonly<{ refused: Unmarked[]; tolerated: Unmarked[]; unused: UnusedMark[] }> => {
  const leftOf = (entry: Unmarked): Unmarked => {
    const excused = excusedIn(entry.file, where, exceptions);
    return {
      file: entry.file,
      member: entry.member,
      missing: entry.missing.filter((feature) => !excused.includes(feature)),
    };
  };
  const refused = found
    .map((entry) => leftOf(entry))
    .filter((entry) => entry.missing.length > NONE);
  const tolerated = found.filter((entry) => leftOf(entry).missing.length === NONE);
  const unused = exceptions
    .filter((exception) => isInScope(exception, where))
    .flatMap((exception) =>
      exception.archives.flatMap((file) =>
        exception.features
          .filter(
            (feature) =>
              !found.some((entry) => entry.file === file && entry.missing.includes(feature)),
          )
          .map((feature) => ({ feature, file })),
      ),
    );
  return { refused, tolerated, unused };
};
