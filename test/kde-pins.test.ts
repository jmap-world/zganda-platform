// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readPins } from "../src/pins";
import { PLATFORMS, type PlatformId, VARIANTS, type Variant } from "../src/platform";
import { describe, expect, test } from "bun:test";
import { basename } from "node:path/posix";
import { kdeOptions } from "../src/recipes/kde";
import { sha256File } from "../src/lib";

const PINS = await readPins("pins", { forBuild: true });
const KDE = PINS.filter((entry) => entry.layers.includes("kde"));
const PLACES = { prefix: "/p", repoRoot: "/repo" };

const named = (name: string): Component => {
  const found = KDE.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no KDE component ${name}`);
  }
  return found;
};

const osOf = (variant: Variant): string => PLATFORMS[variant.platform].os;
const onLinux = VARIANTS.filter((variant) => osOf(variant) === "linux");
const onWindows = VARIANTS.filter((variant) => osOf(variant) === "windows");
const notLinux = VARIANTS.filter((variant) => osOf(variant) !== "linux");
const cases = (variants: readonly Variant[]): (readonly [string, Variant])[] =>
  variants.map((variant) => [variant.id, variant] as const);

/** The options of a KDE component as its build is given them, the layer's own included. */
const optionsOf = (name: string, variant: Variant): string[] =>
  kdeOptions(named(name), variant, PLACES);

/** The KDE components built for a variant. */
const builtFor = (variant: Variant): Component[] => componentsOf("kde", variant.platform, PINS);

const expectAll = (options: readonly string[], wanted: readonly string[]): void => {
  for (const option of wanted) {
    expect(options).toContain(option);
  }
};

/** The patches of each patched component, in the order they apply. */
const PATCHES: Readonly<Record<string, string[]>> = {
  breeze: ["breeze-01-static-style.patch"],
  "breeze-icons": ["breeze-icons-01-no-dark-check-on-windows.patch"],
  kcolorscheme: ["kcolorscheme-01-vcpkg-fix-static-dependencies.patch"],
  kguiaddons: ["kguiaddons-01-qt-wayland-wrappers.patch"],
  ki18n: ["ki18n-01-vcpkg-fix-qml-dependencies.patch", "ki18n-02-static-linktarget.patch"],
  kiconthemes: [
    "kiconthemes-01-vcpkg-export-qml-modules.patch",
    "kiconthemes-02-static-linktarget.patch",
    "kiconthemes-03-static-engine-plugin.patch",
  ],
  kio: ["kio-01-kded-modules-as-plugins.patch"],
  kirigami: ["kirigami-01-vcpkg-fix-static-dependencies.patch", "kirigami-02-no-qml-network.patch"],
  "kirigami-addons": ["kirigami-addons-01-internal-contains.patch"],
  knotifications: ["knotifications-01-static-canberra.patch"],
  kwindowsystem: ["kwindowsystem-01-static-wayland-plugin.patch"],
  "plasma-integration": ["plasma-integration-01-static-theme.patch"],
  "qqc2-desktop-style": [
    "qqc2-desktop-style-01-static.patch",
    "qqc2-desktop-style-02-static-linktarget.patch",
  ],
  sonnet: ["sonnet-01-static-qml-module.patch"],
};

const NONE = 0;
const LINUX: readonly PlatformId[] = ["linux-x64", "linux-arm64"];
const WINDOWS: readonly PlatformId[] = ["windows-x64", "windows-arm64"];

describe.each(cases(VARIANTS))("%s: every KDE build", (_id, variant) => {
  test("is static, builds no tests, documentation, bindings or templates, sets no run path", () => {
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PLACES), [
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
      expect(kdeOptions(entry, variant, PLACES)).not.toContain("-DKF_SKIP_PO_PROCESSING=ON");
    }
  });

  test("installs QML modules and Qt plugins where Qt keeps its own", () => {
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PLACES), [
        "-DKDE_INSTALL_USE_QT_SYS_PATHS=ON",
        "-DKDE_INSTALL_QTPLUGINDIR:PATH=plugins",
        "-DKDE_INSTALL_QMLDIR:PATH=qml",
      ]);
    }
  });

  test("runs gettext's tools from where the job has them", () => {
    for (const entry of builtFor(variant)) {
      const options = kdeOptions(entry, variant, PLACES);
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
      const all = kdeOptions(entry, variant, PLACES);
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

describe.each(cases(onLinux))("%s: the Linux desktop", (_id, variant) => {
  test("every KDE build is for Wayland without X11, and finds what the prefix holds first", () => {
    for (const entry of builtFor(variant)) {
      expectAll(kdeOptions(entry, variant, PLACES), [
        "-DWITH_X11=OFF",
        "-DWITHOUT_X11=ON",
        "-DWITH_WAYLAND=ON",
        "-DCMAKE_PROJECT_INCLUDE=/repo/cmake/find-installed.cmake",
      ]);
    }
  });

  test("Sonnet checks spelling with the base layer's Hunspell", () => {
    expect(optionsOf("sonnet", variant)).toContain("-DCMAKE_REQUIRE_FIND_PACKAGE_HUNSPELL=ON");
  });

  test("KNotifications plays sounds through libcanberra", () => {
    expect(optionsOf("knotifications", variant)).not.toContain(
      "-DCMAKE_DISABLE_FIND_PACKAGE_Canberra=ON",
    );
  });

  test("Solid uses no UDev, and KIO no libacl and no precompiled headers", () => {
    expect(optionsOf("solid", variant)).toContain("-DUDEV_DISABLED=ON");
    expect(optionsOf("kio", variant)).toContain("-DCMAKE_DISABLE_FIND_PACKAGE_ACL=ON");
    expect(optionsOf("kio", variant)).toContain("-DENABLE_PCH=OFF");
  });

  test("fcitx5-qt builds its Qt 6 plugin alone, as a static plugin without X11", () => {
    expectAll(optionsOf("fcitx5-qt", variant), [
      "-DBUILD_ONLY_PLUGIN=ON",
      "-DBUILD_STATIC_PLUGIN=ON",
      "-DENABLE_QT5=OFF",
      "-DENABLE_X11=OFF",
      "-DCMAKE_INSTALL_QT6PLUGINDIR:PATH=plugins",
    ]);
  });

  test("gettext's tools are apt's", () => {
    expectAll(optionsOf("ki18n", variant), [
      "-DGETTEXT_MSGFMT_EXECUTABLE=/usr/bin/msgfmt",
      "-DGETTEXT_MSGMERGE_EXECUTABLE=/usr/bin/msgmerge",
    ]);
  });
});

describe.each(cases(notLinux))("%s: away from Linux", (_id, variant) => {
  test("Sonnet uses the system's spell checker, never a Hunspell the machine has", () => {
    expect(optionsOf("sonnet", variant)).toContain("-DCMAKE_DISABLE_FIND_PACKAGE_HUNSPELL=ON");
  });

  test("no KDE build is pointed at the Linux package finder", () => {
    for (const entry of builtFor(variant)) {
      for (const option of kdeOptions(entry, variant, PLACES)) {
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
      expectAll(kdeOptions(entry, variant, PLACES), [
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
  test("fcitx5-qt and plasma-integration are built on Linux, SnoreToast on Windows", () => {
    expect(named("fcitx5-qt").platforms).toEqual(LINUX);
    expect(named("plasma-integration").platforms).toEqual(LINUX);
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
