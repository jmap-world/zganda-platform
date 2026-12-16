// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! The Linux desktop checks. Each needs a Wayland compositor and a mock xdg-desktop-portal on
//! the session bus, and reads the desktop and platform theme Qt chose when it started, so each
//! runs in a program started for it alone: `all` leaves them out. A check that reads something
//! prints `reading <check> <value>`, which the caller compares with what the desktop and the
//! compositor should give.

use crate::bridge::ffi;
use crate::checks::verdict;

/// One desktop check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DesktopCheck {
    /// The main window maps under the compositor and draws a frame.
    Map,
    /// The portal's colour scheme sets Qt's, at start and when it changes.
    Dark,
    /// A QML FileDialog reaches the portal's FileChooser.
    FileDialog,
    /// Reads the platform theme Qt created.
    Theme,
    /// Reads the decoration qtwayland draws, `none` when the compositor draws it.
    Decoration,
    /// Fontconfig finds the system's fonts and applies the user's configuration.
    Fonts,
    /// KWindowSystem's Wayland back end is in use; reads whether an activation token arrived.
    Activation,
}

pub const ALL: [DesktopCheck; 7] = [
    DesktopCheck::Map,
    DesktopCheck::Dark,
    DesktopCheck::FileDialog,
    DesktopCheck::Theme,
    DesktopCheck::Decoration,
    DesktopCheck::Fonts,
    DesktopCheck::Activation,
];

impl DesktopCheck {
    pub fn name(self) -> &'static str {
        match self {
            DesktopCheck::Map => "desktop-map",
            DesktopCheck::Dark => "desktop-dark",
            DesktopCheck::FileDialog => "desktop-file-dialog",
            DesktopCheck::Theme => "desktop-theme",
            DesktopCheck::Decoration => "desktop-decoration",
            DesktopCheck::Fonts => "desktop-fonts",
            DesktopCheck::Activation => "desktop-activation",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        ALL.iter().copied().find(|check| check.name() == name)
    }

    pub fn run(self) -> Result<(), String> {
        match self {
            DesktopCheck::Map => verdict(ffi::smoke_desktop_map()),
            DesktopCheck::Dark => verdict(ffi::smoke_desktop_dark()),
            DesktopCheck::FileDialog => verdict(ffi::smoke_desktop_file_dialog()),
            DesktopCheck::Fonts => verdict(ffi::smoke_desktop_fonts()),
            DesktopCheck::Theme => self.read(ffi::smoke_desktop_theme()),
            DesktopCheck::Decoration => self.read(ffi::smoke_desktop_decoration()),
            DesktopCheck::Activation => self.read(ffi::smoke_desktop_activation()),
        }
    }

    /// Prints what the check read, when it read something, and returns its verdict.
    fn read(self, result: Vec<String>) -> Result<(), String> {
        let mut fields = result.into_iter();
        let (Some(value), Some(reason)) = (fields.next(), fields.next()) else {
            return Err("the check returned no reading".to_owned());
        };
        if !value.is_empty() {
            println!("reading {} {value}", self.name());
        }
        verdict(reason)
    }
}
