// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Builds the bridge and the QML module with CXX-Qt, then links what the CMake probe's `linkset`
//! target links: every static Qt and KDE library, the objects that Qt's and KDE's packages add
//! (resources, and the `_init` objects whose static initialisers import each plugin), and the
//! QML module of Compiled.qml, in CMake's order.
//!
//! Inputs: SMOKE_PREFIX, the directory the layers are unpacked in; QMAKE, the variant's qmake,
//! which CXX-Qt asks; SMOKE_CMAKE_ARGS, the probe's options for this system, separated by the
//! unit separator; CMAKE, the CMake to run, `cmake` when unset. The variant's compilers and flags
//! come from CC, CXX, CFLAGS, CXXFLAGS and LDFLAGS, which CMake and the cc crate both read.

use std::path::{Path, PathBuf};
use std::process::Command;

use cxx_qt_build::{CxxQtBuilder, QmlModule};
use smoke_fileapi::{Target, read_target};

const UNIT_SEPARATOR: char = '\u{1f}';

/// The per-configuration flags CMake adds of its own, such as `-O3` for Release, which are set
/// empty so that the variant's flags are the only ones the probe's C++ gets.
const PER_CONFIG: [&str; 4] = [
    "C_FLAGS",
    "CXX_FLAGS",
    "EXE_LINKER_FLAGS",
    "STATIC_LINKER_FLAGS",
];

fn env(name: &str) -> Option<String> {
    println!("cargo::rerun-if-env-changed={name}");
    std::env::var(name).ok()
}

fn run(command: &mut Command, what: &str) {
    let status = command
        .status()
        .unwrap_or_else(|e| panic!("cannot run {what}: {e}"));
    assert!(status.success(), "{what} failed");
}

/// Configures the probe, builds the targets of the probe `linkset` depends on, and reads the
/// target.
fn probe(prefix: &Path, msvc: bool) -> Target {
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("set by cargo"));
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("set by cargo")).join("probe");
    let query = out.join(".cmake/api/v1/query");
    std::fs::create_dir_all(&query).expect("the probe's build directory can be made");
    std::fs::write(query.join("codemodel-v2"), b"").expect("the file-API query can be written");
    let cmake_program = env("CMAKE").unwrap_or_else(|| "cmake".to_owned());
    let build_type = if std::env::var("PROFILE").is_ok_and(|p| p == "debug") {
        ("Debug", "DEBUG")
    } else {
        ("Release", "RELEASE")
    };
    let mut cmake = Command::new(&cmake_program);
    cmake
        .arg("-S")
        .arg(manifest.join("probe"))
        .arg("-B")
        .arg(&out)
        .args(["-G", "Ninja"])
        .arg(format!("-DCMAKE_BUILD_TYPE={}", build_type.0))
        .arg(format!("-DCMAKE_PREFIX_PATH={}", prefix.display()))
        .arg(format!("-DQT_HOST_PATH={}", prefix.join("host").display()));
    for flags in PER_CONFIG {
        cmake.arg(format!("-DCMAKE_{flags}_{}=", build_type.1));
    }
    if msvc {
        // Every variant links the C++ runtime statically (`/MT`), as the layers do.
        cmake.args([
            "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW",
            "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
            "-DCMAKE_MSVC_RUNTIME_CHECKS=",
            "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=",
        ]);
    }
    if let Some(extra) = env("SMOKE_CMAKE_ARGS") {
        cmake.args(extra.split(UNIT_SEPARATOR).filter(|arg| !arg.is_empty()));
    }
    run(&mut cmake, "the CMake probe's configuration");

    let reply = out.join(".cmake/api/v1/reply");
    let target = read_target(&reply, "linkset").unwrap_or_else(|e| panic!("{e}"));
    if !target.dependencies.is_empty() {
        run(
            Command::new(&cmake_program)
                .arg("--build")
                .arg(&out)
                .arg("--target")
                .args(&target.dependencies),
            "the build of the probe's own targets",
        );
    }
    target
}

fn main() {
    println!("cargo::rerun-if-changed=probe");
    println!("cargo::rerun-if-changed=cpp");
    println!("cargo::rerun-if-changed=qml");
    env("QMAKE");
    let prefix = PathBuf::from(env("SMOKE_PREFIX").expect("SMOKE_PREFIX is not set"));
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|e| e == "msvc");
    let target = probe(&prefix, msvc);

    let module = QmlModule::new("org.zganda.smoke")
        .version(1, 0)
        .qml_file("qml/Main.qml");
    let mut builder = CxxQtBuilder::new_qml_module(module).files(["src/bridge.rs"]);
    for module in ["Core", "Gui", "Widgets", "Qml", "Quick", "QuickControls2"] {
        builder = builder.qt_module(module);
    }
    let includes = target.includes.clone();
    let sources = target.interface_sources.clone();
    let defines = target.defines.clone();
    // SAFETY: adds the application's C++, the interface sources of the packages it links, and
    // their include directories and definitions to CXX-Qt's cc::Build; none of them changes the
    // code CXX-Qt generates.
    builder = unsafe {
        builder.cc_builder(move |cc| {
            cc.file("cpp/app.cpp");
            cc.file("cpp/desktop.cpp");
            for source in &sources {
                cc.file(source);
            }
            cc.include("cpp");
            for dir in &includes {
                cc.include(dir);
            }
            for (name, value) in &defines {
                cc.define(name, value.as_deref());
            }
            if msvc {
                cc.flag("/std:c++20")
                    .flag("/Zc:__cplusplus")
                    .flag("/permissive-")
                    .flag("/utf-8");
            } else {
                cc.flag("-std=c++20");
            }
        })
    };
    drop(builder.build());

    // After CXX-Qt's own libraries: rustc puts link arguments after the libraries it is told of,
    // so the archives CXX-Qt's objects need come later, as a Unix linker needs them.
    for object in &target.objects {
        println!("cargo::rustc-link-arg={}", object.display());
    }
    for argument in target.link_arguments(Path::is_file) {
        println!("cargo::rustc-link-arg={argument}");
    }
}
