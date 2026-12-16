// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { describe, expect, test } from "bun:test";
import { linkedUnpackCommand, linksListed, unexportedPrograms } from "../src/layers/kde";
import { HOOKS } from "../src/layers/index";

const TWO = 2;

const KCONFIG_TARGETS = [
  "set_target_properties(KF6::kconfig_compiler PROPERTIES",
  `  IMPORTED_LOCATION_RELEASE "\${_IMPORT_PREFIX}/libexec/kf6/kconfig_compiler_kf6"`,
  ")",
].join("\n");

describe("the programs the layer ships", () => {
  test("a program its project's package exports stays, and the others go", () => {
    const added = [
      "libexec/kf6/kconfig_compiler_kf6",
      "libexec/kf6/kconf_update",
      "bin/kreadconfig6",
      "lib/libKF6ConfigCore.a",
      "lib/cmake/KF6Config/KF6ConfigCompilerTargets-release.cmake",
    ];
    expect(unexportedPrograms(added, [KCONFIG_TARGETS])).toEqual([
      "libexec/kf6/kconf_update",
      "bin/kreadconfig6",
    ]);
  });

  test("a program whose name begins another's is not taken for it", () => {
    expect(unexportedPrograms(["libexec/kf6/kconfig_compiler"], [KCONFIG_TARGETS])).toEqual([
      "libexec/kf6/kconfig_compiler",
    ]);
  });

  test("SnoreToast, which KNotifications starts, is exported by its package and stays", () => {
    const targets = `IMPORTED_LOCATION_RELEASE "\${_IMPORT_PREFIX}/bin/snoretoast.exe"`;
    expect(unexportedPrograms(["bin/snoretoast.exe"], [targets])).toEqual([]);
  });
});

describe("breeze-icons on Windows", () => {
  test("each pass unpacks with MSYS2's GNU tar, keeping what an earlier pass made", () => {
    expect(linkedUnpackCommand("D:/cache/b.tar.xz", "D:/work/source")).toEqual([
      "D:/zp/tools/msys2/msys64/usr/bin/tar.exe",
      "--force-local",
      "--skip-old-files",
      "-C",
      "D:/work/source",
      "-xJf",
      "D:/cache/b.tar.xz",
    ]);
  });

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
});

describe("the kde layer's hooks", () => {
  test("the layer has hooks of its own", () => {
    expect(HOOKS.kde).toBeDefined();
  });
});
