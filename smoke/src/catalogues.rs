// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! The translations the program ships, put beside it where Qt and the KDE libraries look for them
//! when it starts, as a program installed on a user's system has them.

use std::path::Path;
use std::{fs, io};

/// The language the checks run in. It is written from right to left, and Qt and every KDE library
/// that loads Qt catalogues have one for it.
pub const LANGUAGE: &str = "ar";

/// The KDE libraries look for `locale` in the program's directory on macOS, and in `data` within it
/// on Windows.
const LOCALE: &str = if cfg!(windows) {
    "data/locale"
} else {
    "locale"
};

/// Copies the catalogues of `LANGUAGE` from the layers in `prefix` into `dir`, the program's.
pub fn ship(prefix: &Path, dir: &Path) -> io::Result<()> {
    // Without a qt.conf Qt looks in `translations`, beside the program. One left in the build
    // directory would name the place itself, and hide that Qt no longer finds it.
    match fs::remove_file(dir.join("qt.conf")) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let qt = dir.join("translations");
    fs::create_dir_all(&qt)?;
    let name = format!("qtbase_{LANGUAGE}.qm");
    fs::copy(prefix.join("translations").join(&name), qt.join(&name))?;

    let messages = Path::new(LANGUAGE).join("LC_MESSAGES");
    let kde = dir.join(LOCALE).join(&messages);
    fs::create_dir_all(&kde)?;
    for entry in fs::read_dir(prefix.join("share/locale").join(&messages))? {
        let entry = entry?;
        if entry.path().extension().is_some_and(|e| e == "qm") {
            fs::copy(entry.path(), kde.join(entry.file_name()))?;
        }
    }
    Ok(())
}
