// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Runs a QCoreApplication from Rust, against the static Qt.

// cxx-qt-lib's C++ is registered by an initialiser that only a crate rustc links can reach.
use cxx_qt_lib as _;

#[cxx_qt::bridge]
mod ffi {
    unsafe extern "C++" {
        include!("probe.h");
        fn probe_run() -> i32;
    }
}

fn main() {
    let text = format!("Rust std, {}", std::env::consts::ARCH);
    println!("REPORT {text}");
    std::process::exit(ffi::probe_run());
}
