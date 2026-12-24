// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import {
  bootstrapperOf,
  compilerOfManifest,
  filledLines,
  needsFilling,
  pinLinesOf,
  vsManifestOf,
} from "../src/build-tools-pin";
import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { sumOf } from "./pins-support";

const BOOTSTRAPPER =
  "https://download.visualstudio.microsoft.com/download/pr/0000/1111/vs_BuildTools.exe";
const VS_MANIFEST =
  "https://download.visualstudio.microsoft.com/download/pr/0000/2222/VisualStudio.vsman";

// The [msvc] table as an update of its version leaves it.
const MOVED = `xcode = "26.6"

[msvc]
# renovate: datasource=custom.visual-studio-build-tools depName=Microsoft.VisualStudio.BuildTools
version = "18.14.0"
compiler = ""
url = ""
sha256 = ""

[[tool]]
name = "pkgconf"
url = "https://example.org/pkgconf.tar.xz"
`;

const FILLED = MOVED.replace('compiler = ""', 'compiler = "19.53.40000"').replace(
  'url = ""',
  `url = "${BOOTSTRAPPER}"`,
);

test("a moved [msvc] table needs filling, and is filled with the compiler and bootstrapper", () => {
  const lines = MOVED.split("\n");
  const pin = pinLinesOf(lines, "environment.toml");
  expect(pin.version).toBe("18.14.0");
  expect(needsFilling(pin)).toBe(true);
  const filled = filledLines(lines, pin, { compiler: "19.53.40000", url: BOOTSTRAPPER });
  expect(filled.join("\n")).toBe(FILLED);
});

test("a complete [msvc] table needs no filling, and filling it empties its sha256", () => {
  const lines = FILLED.replace('sha256 = ""', `sha256 = "${sumOf("a")}"`).split("\n");
  const pin = pinLinesOf(lines, "environment.toml");
  expect(needsFilling(pin)).toBe(false);
  const filled = filledLines(lines, pin, { compiler: "19.53.40000", url: BOOTSTRAPPER });
  expect(filled.join("\n")).toBe(FILLED);
});

test("pinLinesOf refuses a file without an [msvc] table", () => {
  expect(() => pinLinesOf(MOVED.replace("[msvc]", "[other]").split("\n"), "env.toml")).toThrow(
    RefusalError,
  );
});

test("pinLinesOf refuses an [msvc] table without one of its keys, not reading the next table", () => {
  const lines = MOVED.replace('url = ""\n', "").split("\n");
  expect(() => pinLinesOf(lines, "env.toml")).toThrow("`url`");
});

const installerManifest = (
  version: string,
  installers: string,
): string => `PackageIdentifier: Microsoft.VisualStudio.BuildTools
PackageVersion: ${version}
Installers:
${installers}ManifestType: installer
`;

const X64 = `- Architecture: x64
  InstallerType: exe
  InstallerUrl: ${BOOTSTRAPPER}
`;

test("bootstrapperOf takes the x64 installer of the release's manifest", () => {
  expect(bootstrapperOf(installerManifest("18.14.0", X64), "18.14.0", "manifest")).toBe(
    BOOTSTRAPPER,
  );
});

test("bootstrapperOf takes a bootstrapper on Microsoft's general download host", () => {
  const url = "https://download.microsoft.com/download/0000/1111/vs_BuildTools.exe";
  const manifest = installerManifest("18.14.0", X64.replace(BOOTSTRAPPER, url));
  expect(bootstrapperOf(manifest, "18.14.0", "manifest")).toBe(url);
});

test.each([
  ["the manifest of another release", installerManifest("18.13.1", X64)],
  ["no x64 installer", installerManifest("18.14.0", X64.replace("x64", "arm64"))],
  ["two x64 installers", installerManifest("18.14.0", `${X64}${X64}`)],
  [
    "a bootstrapper on another host",
    installerManifest("18.14.0", X64.replace("download.visualstudio.microsoft.com", "example.org")),
  ],
  [
    "a bootstrapper on another host of Microsoft's",
    installerManifest("18.14.0", X64.replace("download.visualstudio", "example")),
  ],
  [
    "a bootstrapper on a host whose name only starts as Microsoft's",
    installerManifest("18.14.0", X64.replace("microsoft.com", "microsoft.com.example.org")),
  ],
  ["a bootstrapper without TLS", installerManifest("18.14.0", X64.replace("https:", "http:"))],
  [
    "an installer that is not vs_BuildTools.exe",
    installerManifest("18.14.0", X64.replace("vs_BuildTools", "vs_Community")),
  ],
])("bootstrapperOf refuses %s", (_what, manifest) => {
  expect(() => bootstrapperOf(manifest, "18.14.0", "manifest")).toThrow(RefusalError);
});

const channelManifest = (release: string): string =>
  JSON.stringify({
    channelItems: [
      { id: "VisualStudio.18.Release", type: "Channel" },
      {
        id: "Microsoft.VisualStudio.Manifests.VisualStudio",
        payloads: [{ fileName: "VisualStudio.vsman", url: VS_MANIFEST }],
        type: "Manifest",
      },
    ],
    info: { productDisplayVersion: release },
  });

test("vsManifestOf gives the Visual Studio manifest of the channel's release", () => {
  expect(vsManifestOf(channelManifest("18.14.0"), "18.14.0", "channel")).toBe(VS_MANIFEST);
});

test("vsManifestOf refuses a channel without the Visual Studio manifest, naming the item", () => {
  const channel = channelManifest("18.14.0").replace(
    "Microsoft.VisualStudio.Manifests.VisualStudio",
    "Microsoft.VisualStudio.Manifests.Other",
  );
  expect(() => vsManifestOf(channel, "18.14.0", "channel")).toThrow(
    "Microsoft.VisualStudio.Manifests.VisualStudio",
  );
});

test("a manifest that does not parse is refused with the name of its file", () => {
  const page = "<!DOCTYPE html><html><body>Moved</body></html>";
  expect(() => vsManifestOf(page, "18.14.0", "the channel")).toThrow(/^the channel: /u);
  expect(() => compilerOfManifest(page, "the VS manifest")).toThrow(/^the VS manifest: /u);
});

test("vsManifestOf refuses a channel whose release has moved on, naming it", () => {
  expect(() => vsManifestOf(channelManifest("18.14.1"), "18.14.0", "channel")).toThrow(
    /18\.14\.1/u,
  );
});

const vsManifest = (x64: string, arm64: string): string =>
  JSON.stringify({
    packages: [
      { id: "Microsoft.VisualCpp.Tools.HostX64.TargetX64", version: x64 },
      { id: "Microsoft.VisualCpp.Tools.HostARM64.TargetARM64", version: arm64 },
      { id: "Microsoft.VC.14.51.Tools.HostX64.TargetX64.base", version: "14.51.36263" },
    ],
  });

test("compilerOfManifest gives the version cl prints for the default toolset's product version", () => {
  expect(compilerOfManifest(vsManifest("14.52.37032", "14.52.37032"), "vsman")).toBe("19.52.37032");
});

test.each([
  ["toolset packages of two versions", vsManifest("14.52.37032", "14.52.37029")],
  ["a product version of another major", vsManifest("15.0.100", "15.0.100")],
  [
    "a missing arm64 toolset package",
    JSON.stringify({
      packages: [{ id: "Microsoft.VisualCpp.Tools.HostX64.TargetX64", version: "14.52.37032" }],
    }),
  ],
])("compilerOfManifest refuses %s", (_what, manifest) => {
  expect(() => compilerOfManifest(manifest, "vsman")).toThrow(RefusalError);
});
