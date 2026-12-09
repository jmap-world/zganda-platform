// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Builds the bridge and the QML module with CXX-Qt, then links what the CMake probe's
//! `linkset` target links: every static Qt and KDE library, the objects Qt's and KDE's CMake
//! packages carry (resources, and the `_init` objects whose static initialisers run
//! Q_IMPORT_QML_PLUGIN and Q_IMPORT_PLUGIN), in CMake's order.
//!
//! Inputs: HELLO_PREFIX, the static Qt and KDE prefix; QMAKE, its qmake, which CXX-Qt reads.

use std::path::{Path, PathBuf};
use std::process::Command;

use cxx_qt_build::{CxxQtBuilder, QmlModule};
use serde_json::Value;

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

/// Splits one CMake command-line fragment into arguments. CMake quotes an argument that holds
/// a space with double quotes, on every platform; nothing else needs undoing.
fn split(fragment: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut any = false;
    for c in fragment.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut current));
                    any = false;
                }
            }
            c => {
                current.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(current);
    }
    out
}

struct Probe {
    link: Vec<(String, String)>,
    /// Objects CMake adds to the target as sources: the `_init` objects of Qt's non-QML static
    /// plugins (platform, image formats, styles), whose initialisers run Q_IMPORT_PLUGIN.
    objects: Vec<PathBuf>,
    /// C++ files a package adds to its consumers as interface sources (KConfigGui's static
    /// initialiser), to compile into the program.
    sources: Vec<PathBuf>,
    includes: Vec<PathBuf>,
    defines: Vec<String>,
}

/// Configures the probe and reads the `linkset` target from CMake's file API.
fn probe(prefix: &Path) -> Probe {
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("probe");
    let query = out.join(".cmake/api/v1/query");
    std::fs::create_dir_all(&query).unwrap();
    std::fs::write(query.join("codemodel-v2"), b"").unwrap();
    let mut cmake = Command::new(std::env::var("CMAKE").unwrap_or_else(|_| "cmake".to_owned()));
    cmake
        .arg("-S")
        .arg(manifest.join("probe"))
        .arg("-B")
        .arg(&out)
        .args(["-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release"])
        .arg(format!("-DCMAKE_PREFIX_PATH={}", prefix.display()));
    if std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc") {
        cmake.arg("-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded");
    }
    if let Ok(target) = std::env::var("MACOSX_DEPLOYMENT_TARGET") {
        cmake.arg(format!("-DCMAKE_OSX_DEPLOYMENT_TARGET={target}"));
    }
    // Where a package's dependency lives outside the prefix, as vcpkg's zlib does on Windows.
    println!("cargo::rerun-if-env-changed=HELLO_CMAKE_ARGS");
    if let Ok(extra) = std::env::var("HELLO_CMAKE_ARGS") {
        cmake.args(extra.split_whitespace());
    }
    let status = cmake.status().expect("cannot run cmake");
    assert!(status.success(), "the CMake probe failed to configure");

    let reply = out.join(".cmake/api/v1/reply");
    let index = std::fs::read_dir(&reply)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("index-"))
        })
        .max()
        .expect("no file API index");
    let index = read_json(&index);
    let codemodel = index["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|object| object["kind"] == "codemodel")
        .expect("no codemodel in the reply");
    let codemodel = read_json(&reply.join(codemodel["jsonFile"].as_str().unwrap()));
    let target = codemodel["configurations"][0]["targets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|target| target["name"] == "linkset")
        .expect("no linkset target");
    let target = read_json(&reply.join(target["jsonFile"].as_str().unwrap()));

    let link = target["link"]["commandFragments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|fragment| {
            (
                fragment["role"].as_str().unwrap_or_default().to_owned(),
                fragment["fragment"].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let group = &target["compileGroups"][0];
    let includes = group["includes"]
        .as_array()
        .map(|list| list.iter().map(|i| PathBuf::from(i["path"].as_str().unwrap())).collect())
        .unwrap_or_default();
    let defines = group["defines"]
        .as_array()
        .map(|list| list.iter().map(|d| d["define"].as_str().unwrap().to_owned()).collect())
        .unwrap_or_default();
    let mut objects = Vec::new();
    let mut sources = Vec::new();
    for source in target["sources"].as_array().unwrap() {
        let path = PathBuf::from(source["path"].as_str().unwrap());
        let path = if path.is_absolute() { path } else { manifest.join("probe").join(path) };
        let name = path.to_string_lossy().into_owned();
        if name.ends_with(".o") || name.ends_with(".obj") {
            objects.push(path);
        } else if name.ends_with(".cpp")
            && !path.starts_with(&out)
            && !path.starts_with(manifest.join("probe"))
        {
            sources.push(path);
        }
    }
    Probe { link, objects, sources, includes, defines }
}

fn main() {
    println!("cargo::rerun-if-env-changed=HELLO_PREFIX");
    println!("cargo::rerun-if-env-changed=QMAKE");
    println!("cargo::rerun-if-changed=probe");
    println!("cargo::rerun-if-changed=cpp");
    let prefix = PathBuf::from(std::env::var_os("HELLO_PREFIX").expect("HELLO_PREFIX is not set"));
    let probe = probe(&prefix);
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc");

    let mut dump = String::new();
    for (role, fragment) in &probe.link {
        dump.push_str(&format!("{role}\t{fragment}\n"));
    }
    for object in &probe.objects {
        dump.push_str(&format!("object\t{}\n", object.display()));
    }
    for source in &probe.sources {
        dump.push_str(&format!("source\t{}\n", source.display()));
    }
    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join("link-fragments.txt"), dump).unwrap();

    let module = QmlModule::new("org.zganda.hello").version(1, 0).qml_file("qml/Main.qml");
    let mut builder = CxxQtBuilder::new_qml_module(module).files(["src/bridge.rs"]);
    for module in ["Core", "Gui", "Widgets", "Qml", "Quick", "QuickControls2"] {
        builder = builder.qt_module(module);
    }
    let includes = probe.includes.clone();
    let sources = probe.sources.clone();
    let defines = probe.defines.clone();
    // SAFETY: only adds the application's source file, include directories and defines to
    // CXX-Qt's own cc::Build; none changes the code CXX-Qt generates.
    builder = unsafe {
        builder.cc_builder(move |cc| {
            cc.file("cpp/app.cpp");
            for source in &sources {
                cc.file(source);
            }
            cc.include("cpp");
            for dir in &includes {
                cc.include(dir);
            }
            for define in &defines {
                match define.split_once('=') {
                    Some((name, value)) => cc.define(name, value),
                    None => cc.define(define, None),
                };
            }
            if msvc {
                cc.flag("/std:c++20").flag("/Zc:__cplusplus").flag("/permissive-").flag("/utf-8");
            } else {
                cc.flag("-std=c++20");
            }
        })
    };
    drop(builder.build());

    // After CXX-Qt's own link lines: rustc places link arguments after the libraries it is
    // told of, so the archives that CXX-Qt's objects need come later, as a Unix linker needs.
    for object in &probe.objects {
        println!("cargo::rustc-link-arg={}", object.display());
    }
    for (role, fragment) in &probe.link {
        if role == "flags" {
            continue;
        }
        for argument in split(fragment) {
            println!("cargo::rustc-link-arg={argument}");
        }
    }
}
