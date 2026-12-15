// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { type Component, componentsOf, optionsFor, readPins } from "../src/pins";
import { PLATFORMS, type PlatformId, VARIANTS, type Variant } from "../src/platform";
import { QT_MODULES, QT_TOOLS_MODULES, qtOptions } from "../src/recipes/qt";
import { describe, expect, test } from "bun:test";

const PINS = await readPins("pins", { forBuild: true });

const named = (name: string): Component => {
  const found = PINS.find((entry) => entry.name === name);
  if (!found) {
    throw new Error(`no component ${name}`);
  }
  return found;
};

const osOf = (variant: Variant): string => PLATFORMS[variant.platform].os;
const onLinux = VARIANTS.filter((variant) => osOf(variant) === "linux");
const onWindows = VARIANTS.filter((variant) => osOf(variant) === "windows");
const notLinux = VARIANTS.filter((variant) => osOf(variant) !== "linux");
const PLATFORM_IDS: readonly PlatformId[] = [
  ...new Set(VARIANTS.map((variant) => variant.platform)),
];
const cases = (variants: readonly Variant[]): (readonly [string, Variant])[] =>
  variants.map((variant) => [variant.id, variant] as const);
type QtLayer = "qt-base" | "qt-declarative" | "qt-rest" | "qt-tools-base" | "qt-tools-rest";
const VARIANT_QT_LAYERS = ["qt-base", "qt-declarative", "qt-rest"] as const;
const namesIn = (layer: QtLayer, platform: PlatformId): string[] =>
  componentsOf(layer, platform, PINS).map((entry) => entry.name);
/** Every module of the variant's Qt, in build order. */
const ALL_QT_MODULES: readonly string[] = VARIANT_QT_LAYERS.flatMap((layer) => QT_MODULES[layer]);

/** The options of a Qt module for a variant, as its build is given them. */
const optionsOf = (name: string, variant: Variant): string[] => optionsFor(named(name), variant);

const expectAll = (options: readonly string[], wanted: readonly string[]): void => {
  for (const option of wanted) {
    expect(options).toContain(option);
  }
};

describe.each(cases(VARIANTS))("%s: the core modules", (_id, variant) => {
  test("qtbase is static, without X11, with accessibility, and builds no examples or tests", () => {
    expectAll(optionsOf("qtbase", variant), [
      "-DBUILD_SHARED_LIBS=OFF",
      "-DFEATURE_xcb=OFF",
      "-DFEATURE_xlib=OFF",
      "-DFEATURE_accessibility=ON",
      "-DQT_BUILD_EXAMPLES=OFF",
      "-DQT_BUILD_TESTS=OFF",
    ]);
  });

  test("Qt's own hardening is off, since the variant's flags carry the platform's", () => {
    expectAll(optionsOf("qtbase", variant), [
      "-DFEATURE_glibc_fortify_source=OFF",
      "-DFEATURE_trivial_auto_var_init_pattern=OFF",
      "-DFEATURE_stack_protector=OFF",
      "-DFEATURE_stack_clash_protection=OFF",
      "-DFEATURE_libstdcpp_assertions=OFF",
      "-DFEATURE_libcpp_hardening=OFF",
      "-DFEATURE_relro_now_linker=OFF",
      "-DFEATURE_intelcet=OFF",
    ]);
  });

  test("qtbase finds its prefix where it runs, not where it was built", () => {
    expect(optionsOf("qtbase", variant)).toContain("-DFEATURE_relocatable=ON");
  });

  test("QML has no network access", () => {
    expect(optionsOf("qtdeclarative", variant)).toContain("-DFEATURE_qml_network=OFF");
  });

  test("the host tools are named last, after the module's options", () => {
    expect(qtOptions(named("qtbase"), variant, "/p/host")).toEqual([
      ...optionsOf("qtbase", variant),
      "-DQT_HOST_PATH=/p/host",
    ]);
  });
});

describe.each(cases(VARIANTS))("%s: the other modules", (_id, variant) => {
  test("Qt Multimedia plays through the platform's FFmpeg, found in the prefix", () => {
    expectAll(optionsOf("qtmultimedia", variant), [
      "-DFEATURE_ffmpeg=ON",
      "-DQT_DEPLOY_FFMPEG=OFF",
    ]);
    expect(qtOptions(named("qtmultimedia"), variant, "/p/host")).toContain("-DFFMPEG_DIR=/p");
    expect(qtOptions(named("qtbase"), variant, "/p/host")).not.toContain("-DFFMPEG_DIR=/p");
  });

  test("Qt's image formats decode WebP and TIFF with the platform's libraries", () => {
    expectAll(optionsOf("qtimageformats", variant), [
      "-DFEATURE_system_webp=ON",
      "-DFEATURE_system_tiff=ON",
    ]);
  });

  test("Qt's catalogues are compiled with the host's Linguist, the only Linguist built", () => {
    expect(qtOptions(named("qttranslations"), variant, "/p/host")).toContain(
      "-DQt6Linguist_DIR=/p/host/lib/cmake/Qt6Linguist",
    );
  });

  test("Qt TextToSpeech leaves out flite", () => {
    expect(optionsOf("qtspeech", variant)).toContain("-DFEATURE_flite=OFF");
  });

  test("no Qt module forces assertions on: the variant's flags are their one place", () => {
    for (const entry of VARIANT_QT_LAYERS.flatMap((layer) =>
      componentsOf(layer, variant.platform, PINS),
    )) {
      for (const option of optionsFor(entry, variant)) {
        expect(option.toLowerCase()).not.toContain("force_asserts");
      }
    }
  });
});

describe("TLS", () => {
  test.each(cases(notLinux))("%s has no OpenSSL", (_id, variant) => {
    expect(optionsOf("qtbase", variant)).toContain("-DFEATURE_openssl=OFF");
  });

  test.each(cases(onLinux))("%s loads OpenSSL at run time", (_id, variant) => {
    expectAll(optionsOf("qtbase", variant), [
      "-DFEATURE_openssl=ON",
      "-DFEATURE_openssl_runtime=ON",
    ]);
  });
});

describe.each(cases(onLinux))("%s: the Linux desktop", (_id, variant) => {
  test("qtbase integrates with the Linux desktops through Wayland, D-Bus, CUPS and GLib", () => {
    const options = optionsOf("qtbase", variant);
    expectAll(options, [
      "-DFEATURE_wayland=ON",
      "-DFEATURE_xkbcommon=ON",
      "-DFEATURE_dbus=ON",
      "-DFEATURE_dbus_linked=ON",
      "-DFEATURE_cups=ON",
      "-DFEATURE_glib=ON",
      "-DFEATURE_gtk3=OFF",
    ]);
    // The xdg-desktop-portal theme has no feature of its own: qtbase builds it wherever D-Bus,
    // MIME types and regular expressions are on, so none of them may be turned off.
    for (const needed of ["dbus", "mimetype", "regularexpression"]) {
      expect(options).not.toContain(`-DFEATURE_${needed}=OFF`);
    }
  });

  test("qtwayland is a client with both decoration plugins, and no compositor", () => {
    const options = optionsOf("qtwayland", variant);
    expectAll(options, ["-DFEATURE_wayland_decoration_adwaita=ON", "-DFEATURE_wayland_server=OFF"]);
    // The bradient decoration has no feature of its own: it is built with the Wayland client.
    expect(options).not.toContain("-DFEATURE_wayland_client=OFF");
    expect(optionsOf("qtbase", variant)).not.toContain("-DFEATURE_wayland_client=OFF");
  });

  test("Qt Multimedia plays sound through PipeWire, loaded at run time, and decodes with VAAPI", () => {
    expectAll(optionsOf("qtmultimedia", variant), [
      "-DFEATURE_gstreamer=OFF",
      "-DFEATURE_pipewire=ON",
      "-DINPUT_pipewire=yes",
      "-DFEATURE_pulseaudio=OFF",
      "-DFEATURE_vaapi=ON",
    ]);
  });

  test("Qt TextToSpeech speaks through speech-dispatcher", () => {
    expect(optionsOf("qtspeech", variant)).toContain("-DFEATURE_speechd=ON");
  });
});

describe("Windows", () => {
  test.each(cases(onWindows))(
    "%s links the compiler's runtime statically and the Universal CRT dynamically",
    (_id, variant) => {
      expect(optionsOf("qtbase", variant)).toContain("-DFEATURE_static_compiler_runtime=ON");
    },
  );

  test.each(cases(onWindows))("%s builds Qt without precompiled headers", (_id, variant) => {
    expect(optionsOf("qtbase", variant)).toContain("-DBUILD_WITH_PCH=OFF");
  });
});

const releases = VARIANTS.filter((variant) => variant.kind === "release");
const notReleases = VARIANTS.filter((variant) => variant.kind !== "release");

describe("optimisation across modules", () => {
  test.each(cases(releases))(
    "%s builds Qt with ltcg and every module with interprocedural optimisation",
    (_id, variant) => {
      expect(optionsOf("qtbase", variant)).toContain("-DFEATURE_ltcg=ON");
      for (const name of ALL_QT_MODULES) {
        expect(optionsOf(name, variant)).toContain(
          "-DCMAKE_INTERPROCEDURAL_OPTIMIZATION_RELEASE=ON",
        );
      }
    },
  );

  test.each(cases(notReleases))("%s builds Qt without ltcg", (_id, variant) => {
    expect(optionsOf("qtbase", variant)).not.toContain("-DFEATURE_ltcg=ON");
  });
});

describe("modules", () => {
  test("the variant's Qt is built in three layers, in order, qtwayland on Linux only", () => {
    const rest = [
      "qtsvg",
      "qtimageformats",
      "qtwayland",
      "qtmultimedia",
      "qtspeech",
      "qttranslations",
    ];
    for (const platform of PLATFORM_IDS) {
      expect(namesIn("qt-base", platform)).toEqual(["qtbase", "qtshadertools"]);
      expect(namesIn("qt-declarative", platform)).toEqual(["qtdeclarative"]);
      expect(namesIn("qt-rest", platform)).toEqual(
        rest.filter((name) => name !== "qtwayland" || PLATFORMS[platform].os === "linux"),
      );
      for (const layer of VARIANT_QT_LAYERS) {
        const pinned = namesIn(layer, platform);
        const listed: readonly string[] = QT_MODULES[layer];
        expect(listed.filter((name) => pinned.includes(name))).toEqual(pinned);
      }
    }
  });

  test("the host's Qt is built in two layers, the translation tools in the second", () => {
    for (const platform of PLATFORM_IDS) {
      expect(namesIn("qt-tools-base", platform)).toEqual(["qtbase", "qtshadertools"]);
      expect(namesIn("qt-tools-rest", platform)).toEqual(["qtdeclarative", "qttools"]);
      expect(namesIn("qt-tools-base", platform)).toEqual([...QT_TOOLS_MODULES["qt-tools-base"]]);
      expect(namesIn("qt-tools-rest", platform)).toEqual([...QT_TOOLS_MODULES["qt-tools-rest"]]);
    }
    for (const variant of VARIANTS) {
      expect(optionsOf("qttools", variant)).toContain("-DFEATURE_linguist=ON");
    }
  });
});

describe("QML", () => {
  test("no Qt option turns the QML JIT off, so it stays on wherever Qt supports it", () => {
    for (const variant of VARIANTS) {
      for (const entry of PINS.filter((component) => component.build === "qt")) {
        for (const option of optionsFor(entry, variant)) {
          expect(option.toLowerCase()).not.toMatch(/qml_jit=(?:off|no|false|0)\b/u);
        }
      }
    }
  });

  test("the host's Qt keeps the features that qmlcachegen and qmltc are built with", () => {
    for (const variant of VARIANTS) {
      const options = [...optionsOf("qtbase", variant), ...optionsOf("qtdeclarative", variant)];
      for (const needed of ["commandlineparser", "xmlstreamwriter"]) {
        expect(options).not.toContain(`-DFEATURE_${needed}=OFF`);
      }
    }
  });
});
