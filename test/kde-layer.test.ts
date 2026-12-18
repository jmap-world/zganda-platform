// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { describe, expect, test } from "bun:test";
import { linksListed, passUntilDone, pluginArchives, unexportedPrograms } from "../src/layers/kde";
import { expectRefusal } from "./pins-support";

const NONE = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FIVE = 5;
const NINE = 9;
const TEN = 10;
const ELEVEN = 11;
const TWELVE = 12;

const KCONFIG_TARGETS = [
  "set_target_properties(KF6::kconfig_compiler PROPERTIES",
  `  IMPORTED_LOCATION_RELEASE "\${_IMPORT_PREFIX}/lib/libexec/kf6/kconfig_compiler_kf6"`,
  ")",
].join("\n");

/** A fake unpacking pass, the links made so far, and how many passes have run. */
interface FakePasses {
  readonly pass: () => Promise<void>;
  readonly count: () => Promise<number>;
  readonly runs: () => number;
}

/**
 * A pass that fails until `needed` passes have run, with `made` counting the links each has
 * made so far: a chain of links needs one pass for each link in it.
 */
const passes = (needed: number, made: readonly number[]): FakePasses => {
  let run = 0;
  return {
    count: async (): Promise<number> => {
      await Promise.resolve();
      return made[run - ONE] ?? NONE;
    },
    pass: async (): Promise<void> => {
      await Promise.resolve();
      run += ONE;
      if (run < needed) {
        throw new Error("tar: Cannot create symlink");
      }
    },
    runs: (): number => run,
  };
};

describe("the programs the layer ships", () => {
  test("a program its project's package exports stays, and the others go", () => {
    const added = [
      "lib/libexec/kf6/kconfig_compiler_kf6",
      "lib/libexec/kf6/kconf_update",
      "bin/kreadconfig6",
      "lib/libKF6ConfigCore.a",
      "lib/cmake/KF6Config/KF6ConfigCompilerTargets-release.cmake",
    ];
    expect(unexportedPrograms(added, [KCONFIG_TARGETS])).toEqual([
      "lib/libexec/kf6/kconf_update",
      "bin/kreadconfig6",
    ]);
  });

  test("a program whose name begins another's is not taken for it", () => {
    expect(unexportedPrograms(["lib/libexec/kf6/kconfig_compiler"], [KCONFIG_TARGETS])).toEqual([
      "lib/libexec/kf6/kconfig_compiler",
    ]);
  });

  test("SnoreToast, which KNotifications starts, is exported by its package and stays", () => {
    const targets = `IMPORTED_LOCATION_RELEASE "\${_IMPORT_PREFIX}/bin/snoretoast.exe"`;
    expect(unexportedPrograms(["bin/snoretoast.exe"], [targets])).toEqual([]);
  });
});

describe("breeze-icons on Windows", () => {
  test("the links an archive holds are counted from its listing", () => {
    const listing = [
      "drwxr-xr-x user/group 0 2026-12-01 10:00 breeze-icons-6.32.0/icons/actions/22/",
      "-rw-r--r-- user/group 912 2026-12-01 10:00 breeze-icons-6.32.0/icons/actions/22/go-up.svg",
      "lrwxrwxrwx user/group 0 2026-12-01 10:00 breeze-icons-6.32.0/icons/actions/22@2x -> 22",
      "lrwxrwxrwx user/group 0 2026-12-01 10:00 breeze-icons-6.32.0/icons/a.svg -> b.svg",
      "",
    ].join("\r\n");
    expect(linksListed(listing)).toBe(TWO);
  });

  test("unpacking passes again as long as each pass makes more links", async () => {
    const fake = passes(FIVE, [NINE, TEN, ELEVEN, TWELVE]);
    await passUntilDone(fake.pass, fake.count);
    expect(fake.runs()).toBe(FIVE);
  });

  test("a pass that makes no link more stops the unpacking", async () => {
    const fake = passes(FIVE, [NINE, TEN, TEN]);
    await expectRefusal(passUntilDone(fake.pass, fake.count), ["10"]);
    expect(fake.runs()).toBe(THREE);
  });
});

describe("the plugin package", () => {
  const PACKAGE = [
    "_zganda_plugin(ALL kimg_qoi plugins/imageformats QOIPlugin Qt6::Gui)",
    "_zganda_plugin(UNIX kimg_eps plugins/imageformats EPSPlugin Qt6::Gui Qt6::PrintSupport)",
    "_zganda_plugin(LINUX sonnet_hunspell plugins/kf6/sonnet HunspellClient",
    "  KF6::SonnetCore hunspell::hunspell)",
    "_zganda_plugin(WIN32 sonnet_ispellchecker plugins/kf6/sonnet ISpellCheckerClient",
    "  KF6::SonnetCore)",
  ].join("\n");

  test("each system is given the archives of the plugins built for it", () => {
    expect(pluginArchives(PACKAGE, "linux")).toEqual([
      "plugins/imageformats/libkimg_qoi.a",
      "plugins/imageformats/libkimg_eps.a",
      "plugins/kf6/sonnet/libsonnet_hunspell.a",
    ]);
    expect(pluginArchives(PACKAGE, "windows")).toEqual([
      "plugins/imageformats/kimg_qoi.lib",
      "plugins/kf6/sonnet/sonnet_ispellchecker.lib",
    ]);
  });
});
