// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readPins } from "../src/pins";
import { type Os, PLATFORMS, type PlatformId, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { basename } from "node:path/posix";
import { kdeOptions } from "../src/recipes/kde";
import { sha256File } from "../src/lib";
import { unexportedPrograms } from "../src/layers/kde";

const PINS = await readPins("pins", { forBuild: true });
const KDE = PINS.filter((entry) => entry.layers.includes("kde"));
const PREFIX = "/p";

const named = (name: string): Component => {
  const found = KDE.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no KDE component ${name}`);
  }
  return found;
};

const osOf = (variant: Variant): string => PLATFORMS[variant.platform].os;
const onWindows = VARIANTS.filter((variant) => osOf(variant) === "windows");
const cases = (variants: readonly Variant[]): (readonly [string, Variant])[] =>
  variants.map((variant) => [variant.id, variant] as const);

/** The options of a KDE component as its build is given them, the layer's own included. */
const optionsOf = (name: string, variant: Variant): string[] =>
  kdeOptions(named(name), variant, PREFIX);

/** The KDE components built for a variant. */
const builtFor = (variant: Variant): Component[] => componentsOf("kde", variant.platform, PINS);

const expectAll = (options: readonly string[], wanted: readonly string[]): void => {
  for (const option of wanted) {
    expect(options).toContain(option);
  }
};

/** Where ECM puts data under the prefix on each system when a build does not say. */
const ECM_DATA: Readonly<Record<Os, string>> = { macos: "share", windows: "bin/data" };
const DATA_OPTION = /^-DKDE_INSTALL_DATAROOTDIR(?::PATH)?=/u;

/** Where a KDE build with these options installs its data, under the prefix. */
const dataDirOf = (options: readonly string[], variant: Variant): string => {
  const given = options.findLast((option) => DATA_OPTION.test(option)) ?? "";
  if (given !== "") {
    return given.replace(DATA_OPTION, "");
  }
  return ECM_DATA[PLATFORMS[variant.platform].os];
};

/** The patches of each patched component, in the order they apply. */
const PATCHES: Readonly<Record<string, string[]>> = {
  breeze: ["breeze-01-static-style.patch"],
  "breeze-icons": ["breeze-icons-01-no-dark-check-on-windows.patch"],
  "extra-cmake-modules": ["extra-cmake-modules-01-link-qm-loader.patch"],
  kcolorscheme: ["kcolorscheme-01-vcpkg-fix-static-dependencies.patch"],
  kconfig: ["kconfig-01-static-linktarget.patch"],
  ki18n: [
    "ki18n-01-vcpkg-fix-qml-dependencies.patch",
    "ki18n-02-static-linktarget.patch",
    "ki18n-03-localedata-static-linktarget.patch",
    "ki18n-04-link-qt-translations.patch",
  ],
  kiconthemes: [
    "kiconthemes-01-vcpkg-export-qml-modules.patch",
    "kiconthemes-02-static-linktarget.patch",
    "kiconthemes-03-static-engine-plugin.patch",
  ],
  kirigami: [
    "kirigami-01-vcpkg-fix-static-dependencies.patch",
    "kirigami-02-no-qml-network.patch",
    "kirigami-03-compile-qml-after-its-imports.patch",
    "kirigami-04-link-qm-loader.patch",
  ],
  "kirigami-addons": [
    "kirigami-addons-01-internal-contains.patch",
    "kirigami-addons-02-compile-qml-after-its-imports.patch",
  ],
  "kirigami-app-components": [
    "kirigami-app-components-01-static-dependencies.patch",
    "kirigami-app-components-02-settings-plugin-names.patch",
    "kirigami-app-components-03-settings-and-shortcuts.patch",
  ],
  kitemmodels: ["kitemmodels-01-static-qml-module.patch"],
  knotifications: ["knotifications-01-static-qml-module.patch"],
  kwindowsystem: ["kwindowsystem-01-static-qml-module.patch"],
  "qqc2-desktop-style": [
    "qqc2-desktop-style-01-static.patch",
    "qqc2-desktop-style-02-static-linktarget.patch",
    "qqc2-desktop-style-03-compile-qml-after-its-imports.patch",
  ],
  sonnet: ["sonnet-01-static-qml-module.patch"],
};

const NONE = 0;
const WINDOWS: readonly PlatformId[] = ["windows-x64", "windows-arm64"];

describe.each(cases(VARIANTS))("%s: every KDE build", (_id, variant) => {
  test("is static, builds no tests, documentation, bindings or templates, sets no run path", () => {
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PREFIX), [
        "-DBUILD_SHARED_LIBS=OFF",
        "-DBUILD_TESTING=OFF",
        "-DBUILD_QCH=OFF",
        "-DBUILD_PYTHON_BINDINGS=OFF",
        "-DKDE_INSTALL_APP_TEMPLATES=OFF",
        "-DKDE_SKIP_RPATH_SETTINGS=ON",
      ]);
    }
  });

  test("builds its translations", () => {
    for (const entry of builtFor(variant)) {
      expect(kdeOptions(entry, variant, PREFIX)).not.toContain("-DKF_SKIP_PO_PROCESSING=ON");
    }
  });

  test("installs QML modules and Qt plugins where Qt keeps its own", () => {
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PREFIX), [
        "-DKDE_INSTALL_USE_QT_SYS_PATHS=ON",
        "-DKDE_INSTALL_QTPLUGINDIR:PATH=plugins",
        "-DKDE_INSTALL_QMLDIR:PATH=qml",
      ]);
    }
  });

  test("runs gettext's tools from where the job has them", () => {
    for (const entry of builtFor(variant)) {
      const options = kdeOptions(entry, variant, PREFIX);
      expect(options.some((option) => option.startsWith("-DGETTEXT_MSGFMT_EXECUTABLE="))).toBe(
        true,
      );
      expect(options.some((option) => option.startsWith("-DGETTEXT_MSGMERGE_EXECUTABLE="))).toBe(
        true,
      );
    }
  });

  test("names the component's own options last, so that they decide", () => {
    for (const entry of builtFor(variant)) {
      const own = optionsFor(entry, variant);
      const all = kdeOptions(entry, variant, PREFIX);
      expect(all.slice(all.length - own.length)).toEqual(own);
    }
  });
});

describe.each(cases(VARIANTS))("%s: the KDE components", (_id, variant) => {
  test("Sonnet builds its QML module", () => {
    expect(optionsOf("sonnet", variant)).toContain("-DSONNET_USE_QML=ON");
  });

  test("KImageFormats reads HEIF, JPEG XL and JPEG 2000, and leaves JPEG XR out", () => {
    expectAll(optionsOf("kimageformats", variant), [
      "-DKIMAGEFORMATS_HEIF=ON",
      "-DKIMAGEFORMATS_JXL=ON",
      "-DKIMAGEFORMATS_JP2=ON",
      "-DKIMAGEFORMATS_WITH_KNOWN_CRASHES_JXR=OFF",
    ]);
  });

  test("KArchive does not look for bzip2, liblzma or OpenSSL, which the pin leaves out", () => {
    expectAll(optionsOf("karchive", variant), [
      "-DCMAKE_DISABLE_FIND_PACKAGE_BZip2=ON",
      "-DCMAKE_DISABLE_FIND_PACKAGE_LibLZMA=ON",
      "-DCMAKE_DISABLE_FIND_PACKAGE_OpenSSL=ON",
    ]);
  });

  test("breeze-icons builds its icons into a library", () => {
    expect(optionsOf("breeze-icons", variant)).toContain("-DWITH_ICONS_LIBRARY=ON");
  });

  test("KNotifications and KStatusNotifierItem are built", () => {
    const names = builtFor(variant).map((entry) => entry.name);
    expectAll(names, ["knotifications", "kstatusnotifieritem", "kimageformats"]);
  });

  test("kstatusnotifieritem looks for no X11", () => {
    expect(optionsOf("kstatusnotifieritem", variant)).toContain("-DWITHOUT_X11=ON");
  });
});

describe.each(cases(VARIANTS))("%s: the data of every KDE build", (_id, variant) => {
  test("installs its catalogues in share/locale, where the layer keeps them", () => {
    for (const entry of builtFor(variant)) {
      const data = dataDirOf(kdeOptions(entry, variant, PREFIX), variant);
      const catalogue = `${data}/locale/de/LC_MESSAGES/${entry.name}.mo`;
      expect(catalogue).toStartWith("share/locale/");
      expect(unexportedPrograms([catalogue], [])).toEqual([]);
    }
  });
});

describe.each(cases(VARIANTS))("%s: the system's services", (_id, variant) => {
  test("Sonnet uses the system's spell checker, never a Hunspell the machine has", () => {
    expect(optionsOf("sonnet", variant)).toContain("-DCMAKE_DISABLE_FIND_PACKAGE_HUNSPELL=ON");
  });

  test("no KDE build runs a CMake file of its own before the project", () => {
    for (const entry of builtFor(variant)) {
      for (const option of kdeOptions(entry, variant, PREFIX)) {
        expect(option).not.toStartWith("-DCMAKE_PROJECT_INCLUDE=");
      }
    }
  });

  test("KI18n links the base layer's libintl", () => {
    expect(
      optionsOf("ki18n", variant).some((option) =>
        option.startsWith("-DLibIntl_LIBRARIES=/p/lib/"),
      ),
    ).toBe(true);
    expect(optionsOf("ki18n", variant)).toContain("-DLibIntl_INCLUDE_DIRS=/p/include");
  });
});

describe.each(cases(onWindows))("%s: Windows", (_id, variant) => {
  test("KNotifications shows toasts through SnoreToast", () => {
    expect(optionsOf("knotifications", variant)).toContain("-DWITH_SNORETOAST=ON");
  });

  test("every KDE build finds the base layer's static zlib by its file", () => {
    let library = "/p/lib/libzs.lib";
    if (variant.kind === "debug") {
      library = "/p/lib/libzsd.lib";
    }
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PREFIX), [
        `-DZLIB_LIBRARY=${library}`,
        "-DZLIB_INCLUDE_DIR=/p/include",
      ]);
    }
  });

  test("gettext's tools are MSYS2's", () => {
    const options = optionsOf("ki18n", variant);
    expectAll(options, [
      "-DGETTEXT_MSGFMT_EXECUTABLE=D:/zp/tools/msys2/msys64/usr/bin/msgfmt.exe",
      "-DGETTEXT_MSGMERGE_EXECUTABLE=D:/zp/tools/msys2/msys64/usr/bin/msgmerge.exe",
    ]);
  });

  test("KCoreAddons is built without precompiled headers", () => {
    expect(optionsOf("kcoreaddons", variant)).toContain("-DENABLE_PCH=OFF");
  });

  test("KImageFormats reads pkg-config files as a static link does", () => {
    expect(optionsOf("kimageformats", variant)).toContain("-DPKG_CONFIG_ARGN=--static");
  });
});

describe("where each component is built", () => {
  test("SnoreToast is built on Windows", () => {
    expect(named("snoretoast").platforms).toEqual(WINDOWS);
  });
});

describe("the patch set", () => {
  test("each component has its patches, in the order they apply", () => {
    const patched = Object.fromEntries(
      KDE.filter((entry) => entry.patches.length > NONE).map((entry) => [
        entry.name,
        entry.patches.map((patch) => basename(patch.file)),
      ]),
    );
    expect(patched).toEqual(PATCHES);
  });

  test("each patch is in its component's directory", () => {
    for (const entry of KDE) {
      for (const patch of entry.patches) {
        expect(patch.file).toBe(`patches/${entry.name}/${basename(patch.file)}`);
      }
    }
  });

  test("every patch matches its pinned sha256", async () => {
    const sums = await Promise.all(
      KDE.flatMap((entry) =>
        entry.patches.map(async (patch) => ({ actual: await sha256File(patch.file), patch })),
      ),
    );
    for (const { actual, patch } of sums) {
      expect(`${patch.file} ${actual}`).toBe(`${patch.file} ${patch.sha256}`);
    }
  });
});
