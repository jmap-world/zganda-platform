// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! A Qt Core program linked against the static Qt alone, to see which C runtime flags let
//! MSVC link Rust's objects with Qt's.

use cxx_qt_build::CxxQtBuilder;

fn main() {
    let builder = CxxQtBuilder::new().files(["src/main.rs"]);
    // SAFETY: only adds a source file and its include directory to CXX-Qt's own cc::Build.
    let builder = unsafe {
        builder.cc_builder(|cc| {
            cc.file("cpp/probe.cpp").include("cpp");
            cc.flag_if_supported("/std:c++20").flag_if_supported("/Zc:__cplusplus").flag_if_supported("/permissive-");
        })
    };
    drop(builder.build());
}
