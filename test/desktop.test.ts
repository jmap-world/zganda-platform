// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { checksOf, expectedDesktop } from "../src/smoke/desktop";
import { expect, test } from "bun:test";
import { readingsOf } from "../src/smoke/desktop-checks";

test("expectedDesktop gives KDE plasma-integration's theme, bradient under weston", () => {
  expect(expectedDesktop("KDE", "weston")).toEqual({ decoration: "bradient", theme: "kde" });
});

test("expectedDesktop gives KDE no client decoration under sway", () => {
  expect(expectedDesktop("KDE", "sway")).toEqual({ decoration: "none", theme: "kde" });
});

test("expectedDesktop gives GNOME the portal theme and adwaita under weston", () => {
  expect(expectedDesktop("GNOME", "weston")).toEqual({
    decoration: "adwaita",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop gives GNOME no client decoration under sway", () => {
  expect(expectedDesktop("GNOME", "sway")).toEqual({
    decoration: "none",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop gives COSMIC the portal theme and bradient under weston", () => {
  expect(expectedDesktop("COSMIC", "weston")).toEqual({
    decoration: "bradient",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop gives COSMIC no client decoration under sway", () => {
  expect(expectedDesktop("COSMIC", "sway")).toEqual({
    decoration: "none",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop gives sway the portal theme and bradient under weston", () => {
  expect(expectedDesktop("sway", "weston")).toEqual({
    decoration: "bradient",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop gives sway no client decoration under sway", () => {
  expect(expectedDesktop("sway", "sway")).toEqual({
    decoration: "none",
    theme: "xdgdesktopportal",
  });
});

test("expectedDesktop treats an unknown desktop as one with no integration of its own", () => {
  expect(expectedDesktop("Hyprland", "weston")).toEqual({
    decoration: "bradient",
    theme: "xdgdesktopportal",
  });
});

test("checksOf leaves out the portal's dark setting and file dialog under KDE", () => {
  const checks = checksOf("KDE");
  expect(checks).toContain("desktop-map");
  expect(checks).not.toContain("desktop-dark");
  expect(checks).not.toContain("desktop-file-dialog");
});

test("checksOf runs the portal's dark setting and file dialog on every other desktop", () => {
  for (const desktop of ["GNOME", "COSMIC", "sway"]) {
    expect(checksOf(desktop)).toContain("desktop-dark");
    expect(checksOf(desktop)).toContain("desktop-file-dialog");
  }
});

test("readingsOf reads what each check reported, and leaves out other lines", () => {
  expect(
    readingsOf(
      "[debug] a message\nreading desktop-theme kde\nok desktop-theme\nreading desktop-decoration none\n",
    ),
  ).toEqual({ "desktop-decoration": "none", "desktop-theme": "kde" });
});
