// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Opens a Kirigami window from Rust with every Qt and KDE library linked statically.

mod bridge;

fn main() {
    std::process::exit(bridge::qobject::hello_run());
}
