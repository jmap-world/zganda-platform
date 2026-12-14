// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import type { EnabledKind, EnabledLists } from "../src/components";
import { describe, expect, test } from "bun:test";
import { checkFfmpegConfig as checkWith } from "../src/checks/ffmpeg";
import { file } from "bun";
import { readPins } from "../src/pins";
import { relocateText } from "../src/layers/media";

const CONFIG_H = await file("test/fixtures/ffmpeg/config.h").text();
const COMPONENTS_H = await file("test/fixtures/ffmpeg/config_components.h").text();
const PINNED = await readPins("pins", { forBuild: true });
const pinnedLists = (): EnabledLists => {
  const ffmpeg = PINNED.find((entry) => entry.name === "ffmpeg");
  if (!ffmpeg) {
    throw new Error("the pins have no ffmpeg");
  }
  return ffmpeg.enable ?? {};
};
const ALLOWED = pinnedLists();
const DECODERS = ALLOWED.decoder ?? [];
const NONE = 0;
const ONE = 1;
const FOUR = 4;

/** The fixture's `config_components.h` with one component's line set to 1. */
const enabling = (name: string): string => {
  const line = `#define CONFIG_${name} 0`;
  if (!COMPONENTS_H.includes(line)) {
    throw new Error(`the fixture has no line \`${line}\``);
  }
  return COMPONENTS_H.replace(line, `#define CONFIG_${name} 1`);
};

/** The fixture's `config.h` with its recorded configuration changed. */
const configuring = (change: (options: string) => string): string => {
  const found = /^#define FFMPEG_CONFIGURATION "(?<options>.*)"$/mu.exec(CONFIG_H);
  if (!found) {
    throw new Error("the fixture has no FFMPEG_CONFIGURATION");
  }
  const { options = "" } = found.groups ?? {};
  return CONFIG_H.replace(options, change(options));
};

/** The check, with the decoders and demuxers the FFmpeg pin enables. */
const checkFfmpegConfig = (configH: string, configComponentsH: string): string[] =>
  checkWith(configH, configComponentsH, ALLOWED);

const adding =
  (...added: readonly string[]) =>
  (options: string): string =>
    [options, ...added].join(" ");

test("the approved configuration has no violation", () => {
  expect(checkFfmpegConfig(CONFIG_H, COMPONENTS_H)).toEqual([]);
});

test("the approved configuration of each platform's hardware decoders has no violation", () => {
  const linux = configuring(adding("--enable-vaapi", "--enable-libdrm"));
  const windows = configuring(
    adding("--toolchain=msvc", "--target-os=win64", "--enable-d3d11va", "--enable-dxva2"),
  );
  expect(checkFfmpegConfig(linux, enabling("H264_VAAPI_HWACCEL"))).toEqual([]);
  expect(checkFfmpegConfig(windows, enabling("HEVC_D3D11VA_HWACCEL"))).toEqual([]);
});

test("options whose values the configuration quotes are read whole", () => {
  const quoted = configuring(adding("'--extra-cflags=-O2 -flto=thin'", "--extra-ldflags='-x y'"));
  expect(checkFfmpegConfig(quoted, COMPONENTS_H)).toEqual([]);
});

test("the pin names the decoders and demuxers the check reads", () => {
  expect(ALLOWED.decoder).toContain("h264");
  expect(ALLOWED.demuxer).toContain("mov");
});

describe("a decoder or demuxer the pin does not name is refused, naming it", () => {
  test.each([
    ["the WavPack decoder", "WAVPACK_DECODER", "wavpack decoder"],
    ["the APE decoder", "APE_DECODER", "ape decoder"],
    ["FFmpeg's GIF decoder", "GIF_DECODER", "gif decoder"],
    ["the APE demuxer", "APE_DEMUXER", "ape demuxer"],
    ["the GIF demuxer", "GIF_DEMUXER", "gif demuxer"],
  ])("%s", (_what, line, named) => {
    const found = checkFfmpegConfig(CONFIG_H, enabling(line));
    expect(found).toHaveLength(ONE);
    expect(found.join("\n")).toContain(named);
  });

  test("with no list of a kind, every component of that kind is refused", () => {
    const found = checkWith(CONFIG_H, COMPONENTS_H, { demuxer: ALLOWED.demuxer ?? [] });
    expect(found).toHaveLength(DECODERS.length);
  });
});

/** The pin's lists with one more name of a kind. */
const withName = (kind: EnabledKind, name: string): EnabledLists => {
  const lists: Partial<Record<EnabledKind, readonly string[]>> = {
    decoder: DECODERS,
    demuxer: ALLOWED.demuxer ?? [],
    hwaccel: ALLOWED.hwaccel ?? [],
    parser: ALLOWED.parser ?? [],
  };
  lists[kind] = [...(lists[kind] ?? []), name];
  return lists;
};

describe("a name in the pin's lists that configure does not turn on is refused, naming it", () => {
  test.each([
    ["a misspelled decoder", "decoder", "h246"],
    ["a demuxer left off", "demuxer", "ape"],
    ["a parser left off", "parser", "tak"],
  ] as const)("%s", (_what, kind, name) => {
    const found = checkWith(CONFIG_H, COMPONENTS_H, withName(kind, name));
    expect(found).toHaveLength(ONE);
    expect(found.join("\n")).toContain(`${name} ${kind}`);
  });

  test("a hardware decoder configure leaves out on this platform is not refused", () => {
    expect(checkWith(CONFIG_H, COMPONENTS_H, withName("hwaccel", "h264_d3d11va"))).toEqual([]);
  });
});

describe("a config.h that turns on code under another licence is refused, naming it", () => {
  test.each(["GPL", "NONFREE", "VERSION3"])("CONFIG_%s", (name) => {
    const line = `#define CONFIG_${name} 0`;
    expect(CONFIG_H).toContain(line);
    const changed = CONFIG_H.replace(line, `#define CONFIG_${name} 1`);
    const violations = checkFfmpegConfig(changed, COMPONENTS_H);
    expect(violations).toHaveLength(ONE);
    expect(violations.join("\n")).toContain(`CONFIG_${name}`);
  });
});

describe("a configuration that breaks a rule is refused, naming the rule", () => {
  test.each([
    ["an encoder", "AAC_ENCODER", "aac"],
    ["a muxer", "MP4_MUXER", "mp4"],
    ["the http protocol", "HTTP_PROTOCOL", "http"],
    ["the tcp protocol", "TCP_PROTOCOL", "tcp"],
    ["the tls protocol", "TLS_PROTOCOL", "tls"],
    ["the udp protocol", "UDP_PROTOCOL", "udp"],
    ["the rtmp protocol", "RTMP_PROTOCOL", "rtmp"],
  ])("%s", (_what, line, name) => {
    const found = checkFfmpegConfig(CONFIG_H, enabling(line));
    expect(found).toHaveLength(ONE);
    expect(found.join("\n")).toContain(name);
  });

  test.each([
    ["--enable-gpl", configuring(adding("--enable-gpl"))],
    ["--enable-nonfree", configuring(adding("--enable-nonfree"))],
    [
      "--disable-autodetect",
      configuring((options) => options.replace(" --disable-autodetect", "")),
    ],
  ])("%s", (option, configH) => {
    const found = checkFfmpegConfig(configH, COMPONENTS_H);
    expect(found).toHaveLength(ONE);
    expect(found.join("\n")).toContain(option);
  });

  test("a config.h without FFMPEG_CONFIGURATION", () => {
    const found = checkFfmpegConfig("#define CONFIG_GPL 0\n", COMPONENTS_H);
    expect(found.length).toBeGreaterThan(NONE);
    expect(found.join("\n")).toContain("FFMPEG_CONFIGURATION");
  });

  test("each violation is reported, not only the first", () => {
    const configH = configuring(adding("--enable-gpl", "--enable-nonfree"));
    const componentsH = enabling("AAC_ENCODER").replace(
      "#define CONFIG_HTTP_PROTOCOL 0",
      "#define CONFIG_HTTP_PROTOCOL 1",
    );
    expect(checkFfmpegConfig(configH, componentsH)).toHaveLength(FOUR);
  });
});

describe("relocateText", () => {
  const PREFIX = "/zp/prefix";

  test("cmake: the quoted prefix becomes the directory three levels above the file", () => {
    const text = `set(__qt_initially_configured_ffmpeg_dir "${PREFIX}")\n`;
    const done = relocateText(text, "cmake", PREFIX);
    expect(done).toBe(
      `set(__qt_initially_configured_ffmpeg_dir "\${CMAKE_CURRENT_LIST_DIR}/../../..")\n`,
    );
    expect(done).not.toContain(PREFIX);
  });

  test("cmake: a quoted path under the prefix starts from the same directory", () => {
    const text = `set(__qt_initial_c_compiler "${PREFIX}/toolchain/bin/clang")\n`;
    const done = relocateText(text, "cmake", PREFIX);
    expect(done).toBe(
      `set(__qt_initial_c_compiler "\${CMAKE_CURRENT_LIST_DIR}/../../../toolchain/bin/clang")\n`,
    );
  });

  test("pc: every occurrence becomes the directory two levels above the file", () => {
    const text = `prefix=${PREFIX}\nlibdir=${PREFIX}/lib\nincludedir=${PREFIX}/include\n`;
    const done = relocateText(text, "pc", PREFIX);
    expect(done).toBe(
      `prefix=\${pcfiledir}/../..\nlibdir=\${pcfiledir}/../../lib\nincludedir=\${pcfiledir}/../../include\n`,
    );
  });

  test("pc: a Windows prefix is replaced in its native spelling and in MSYS2's", () => {
    const windows = "D:/zp/prefix";
    const text = `prefix=/d/zp/prefix\nlibdir=${windows}/lib\nLibs: -L/d/zp/prefix/lib -lavcodec\n`;
    const done = relocateText(text, "pc", windows);
    expect(done).toBe(
      `prefix=\${pcfiledir}/../..\nlibdir=\${pcfiledir}/../../lib\nLibs: -L\${pcfiledir}/../../lib -lavcodec\n`,
    );
    expect(done).not.toContain("zp/prefix");
  });

  test("pri: the prefix and its slash become Qt's install prefix", () => {
    const text = `QMAKE_INCDIR_FFMPEG = ${PREFIX}/include\nQMAKE_LIBS_FFMPEG = ${PREFIX}/lib/libavcodec.a\n`;
    const done = relocateText(text, "pri", PREFIX);
    expect(done).toBe(
      "QMAKE_INCDIR_FFMPEG = $$[QT_INSTALL_PREFIX]/include\nQMAKE_LIBS_FFMPEG = $$[QT_INSTALL_PREFIX]/lib/libavcodec.a\n",
    );
    expect(done).not.toContain(PREFIX);
  });
});

describe("relocateText for a package installed below the prefix", () => {
  const PREFIX = "/zp/prefix";
  const BELOW = { above: 1, prefix: PREFIX };

  test("cmake: the prefix is reached one directory further up", () => {
    const text = `set(dir "${PREFIX}/lib")\nset(top "${PREFIX}")\n`;
    expect(relocateText(text, "cmake", BELOW)).toBe(
      `set(dir "\${CMAKE_CURRENT_LIST_DIR}/../../../../lib")\nset(top "\${CMAKE_CURRENT_LIST_DIR}/../../../..")\n`,
    );
  });

  test("pri: the prefix is the parent of Qt's install prefix", () => {
    const text = `QMAKE_LIBS_ICU = -L"${PREFIX}/lib" -licuuc\n`;
    expect(relocateText(text, "pri", BELOW)).toBe(
      'QMAKE_LIBS_ICU = -L"$$[QT_INSTALL_PREFIX]/../lib" -licuuc\n',
    );
  });
});
