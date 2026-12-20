// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Reads one target of a CMake build tree through CMake's file API (`codemodel-v2`): its link
//! line, the object files and interface C++ sources CMake adds to it, its include directories,
//! its definitions and the targets of the project it depends on.
//!
//! The format is CMake's `cmake-file-api(7)`. A reply directory holds an `index-*.json` naming
//! the codemodel file, which names one file for each target. A source path is relative to the
//! top-level source directory when it is inside it, and absolute otherwise. Ninja runs every
//! command from the top-level build directory, so a relative path on the link line is relative
//! to that directory.

use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::Value;

/// Why a reply could not be read: a file that is missing or not JSON, or a value that is not
/// where `cmake-file-api(7)` puts it.
#[derive(Debug)]
pub struct Error(String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

fn error(message: impl Into<String>) -> Error {
    Error(message.into())
}

/// One fragment of a link line, with the role CMake gives it: `flags`, `libraries`,
/// `libraryPath` or `frameworkPath`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fragment {
    pub role: String,
    pub text: String,
}

/// What a program built outside CMake needs from one target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    /// The top-level build directory, against which a relative path on the link line resolves.
    pub build_dir: PathBuf,
    /// The link line, in CMake's order.
    pub fragments: Vec<Fragment>,
    /// Object files CMake adds to the target as sources, such as the `_init` objects of Qt's
    /// static plugins, whose static initialisers import the plugin.
    pub objects: Vec<PathBuf>,
    /// C++ files that a linked package adds to its consumers as interface sources.
    pub interface_sources: Vec<PathBuf>,
    /// The include directories of the target's C++ sources.
    pub includes: Vec<PathBuf>,
    /// The definitions of the target's C++ sources, as a name and an optional value.
    pub defines: Vec<(String, Option<String>)>,
    /// The names of the targets of the project that must be built before the target links.
    pub dependencies: Vec<String>,
}

fn read_json(path: &Path) -> Result<Value, Error> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| error(format!("cannot read {}: {e}", path.display())))?;
    serde_json::from_str(&text).map_err(|e| error(format!("{}: {e}", path.display())))
}

fn text<'a>(value: &'a Value, key: &str, file: &str) -> Result<&'a str, Error> {
    value[key]
        .as_str()
        .ok_or_else(|| error(format!("{file}: `{key}` is not a string")))
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().map_or(&[], Vec::as_slice)
}

/// The newest index file of a reply directory. Its name holds the time it was written, so the
/// greatest name is the newest.
fn index_file(reply: &Path) -> Result<PathBuf, Error> {
    let entries = std::fs::read_dir(reply)
        .map_err(|e| error(format!("cannot list {}: {e}", reply.display())))?;
    entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("index-") && name.ends_with(".json"))
        })
        .max()
        .ok_or_else(|| error(format!("{} holds no index file", reply.display())))
}

/// A path the file API wrote, made absolute against `base` when it is relative.
fn absolute(path: &str, base: &Path) -> PathBuf {
    let path = PathBuf::from(path);
    if path.is_absolute() {
        path
    } else {
        base.join(path)
    }
}

fn is_object(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext == "o" || ext == "obj")
}

fn is_cxx(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ["cpp", "cxx", "cc"].contains(&ext))
}

fn define(text: &str) -> (String, Option<String>) {
    match text.split_once('=') {
        Some((name, value)) => (name.to_owned(), Some(value.to_owned())),
        None => (text.to_owned(), None),
    }
}

/// Reads the target `name` from the reply in `reply`, the `.cmake/api/v1/reply` directory of a
/// build tree configured with a `codemodel-v2` query.
pub fn read_target(reply: &Path, name: &str) -> Result<Target, Error> {
    let index = read_json(&index_file(reply)?)?;
    let codemodel = list(&index, "objects")
        .iter()
        .find(|object| object["kind"] == "codemodel")
        .ok_or_else(|| error("the reply's index names no codemodel"))?;
    let codemodel = read_json(&reply.join(text(codemodel, "jsonFile", "index")?))?;
    let source_dir = PathBuf::from(text(&codemodel["paths"], "source", "codemodel")?);
    let build_dir = PathBuf::from(text(&codemodel["paths"], "build", "codemodel")?);
    let configuration = list(&codemodel, "configurations")
        .first()
        .ok_or_else(|| error("the codemodel has no configuration"))?;
    let entry = list(configuration, "targets")
        .iter()
        .find(|target| target["name"] == name)
        .ok_or_else(|| error(format!("the codemodel has no target `{name}`")))?;
    let target = read_json(&reply.join(text(entry, "jsonFile", "codemodel")?))?;
    target_of(&target, &source_dir, build_dir)
}

fn target_of(target: &Value, source_dir: &Path, build_dir: PathBuf) -> Result<Target, Error> {
    let fragments = list(&target["link"], "commandFragments")
        .iter()
        .map(|fragment| {
            Ok(Fragment {
                role: text(fragment, "role", "target")?.to_owned(),
                text: text(fragment, "fragment", "target")?.to_owned(),
            })
        })
        .collect::<Result<Vec<_>, Error>>()?;
    let groups = list(target, "compileGroups");
    let group = groups
        .iter()
        .find(|group| group["language"] == "CXX")
        .or_else(|| groups.first());
    let includes = group.map_or(&[][..], |group| list(group, "includes"));
    let includes = includes
        .iter()
        .map(|include| text(include, "path", "target").map(PathBuf::from))
        .collect::<Result<Vec<_>, Error>>()?;
    let defines = group.map_or(&[][..], |group| list(group, "defines"));
    let defines = defines
        .iter()
        .map(|item| text(item, "define", "target").map(define))
        .collect::<Result<Vec<_>, Error>>()?;
    let mut objects = Vec::new();
    let mut interface_sources = Vec::new();
    for source in list(target, "sources") {
        let path = absolute(text(source, "path", "target")?, source_dir);
        if is_object(&path) {
            objects.push(path);
        } else if is_cxx(&path) && !path.starts_with(source_dir) && !path.starts_with(&build_dir) {
            interface_sources.push(path);
        }
    }
    let dependencies = list(target, "dependencies")
        .iter()
        .map(|dependency| {
            let id = text(dependency, "id", "target")?;
            Ok(id.split_once("::").map_or(id, |(name, _)| name).to_owned())
        })
        .collect::<Result<Vec<_>, Error>>()?;
    Ok(Target {
        build_dir,
        fragments,
        objects,
        interface_sources,
        includes,
        defines,
        dependencies,
    })
}

/// Splits one fragment of a command line into its arguments. CMake puts double quotes around an
/// argument that holds a space, on every system; nothing else needs undoing.
pub fn split(fragment: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in fragment.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    out.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        out.push(current);
    }
    out
}

impl Target {
    /// The libraries and options of the link line, one argument each, in CMake's order. The
    /// fragments of role `flags` are left out: they hold the compiler driver's flags, which a
    /// link that rustc runs takes from its own flags, and also the link options packages add
    /// to their consumers (`INTERFACE_LINK_OPTIONS`, such as the `LDFLAGS_OTHER` of a
    /// pkg-config module, `-pthread` for one). A symbol missing from rustc's link may need one
    /// of them. A relative argument that names a file
    /// of the build tree, a library of the project such as `libsmoke_compiled.a`, is made
    /// absolute; any other, such as a system library MSVC finds by name, is kept as it is.
    pub fn link_arguments(&self, is_file: impl Fn(&Path) -> bool) -> Vec<String> {
        self.fragments
            .iter()
            .filter(|fragment| fragment.role != "flags")
            .flat_map(|fragment| split(&fragment.text))
            .map(|argument| {
                let path = Path::new(&argument);
                let candidate = self.build_dir.join(path);
                if !argument.starts_with('-') && path.is_relative() && is_file(&candidate) {
                    candidate.to_string_lossy().into_owned()
                } else {
                    argument
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reply CMake 4.5 wrote for `fixtures/fileapi/project`, with its directories written as
    /// `/probe/project`, `/probe/build` and `/probe/prefix`: a `linkset` executable linking a
    /// library of the project, an imported static library with an interface C++ source and an
    /// object, and a system library.
    fn fixture() -> Target {
        let reply = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/fileapi/reply");
        read_target(&reply, "linkset").expect("the fixture reply reads")
    }

    #[test]
    fn reads_the_link_line_in_order() {
        let target = fixture();
        let libraries: Vec<&str> = target
            .fragments
            .iter()
            .filter(|fragment| fragment.role == "libraries")
            .map(|fragment| fragment.text.as_str())
            .collect();
        assert_eq!(
            libraries,
            ["libinproject.a", "/probe/prefix/lib/libimported.a", "-lm"]
        );
    }

    #[test]
    fn makes_a_library_of_the_project_absolute_and_leaves_flags_out() {
        let target = fixture();
        // The library is joined to the build directory with the system's separator, a
        // backslash on Windows.
        let built = Path::new("/probe/build").join("libinproject.a");
        let arguments = target.link_arguments(|path| path == built);
        assert_eq!(
            arguments,
            [
                built.to_string_lossy().as_ref(),
                "/probe/prefix/lib/libimported.a",
                "-lm"
            ]
        );
    }

    #[test]
    fn keeps_a_name_that_is_no_file_of_the_build_tree() {
        let target = fixture();
        assert!(
            target
                .link_arguments(|_| false)
                .contains(&"libinproject.a".to_owned())
        );
    }

    #[test]
    fn finds_objects_and_interface_sources() {
        let target = fixture();
        assert_eq!(
            target.objects,
            [PathBuf::from("/probe/prefix/lib/objects/plugin_init.o")]
        );
        assert_eq!(
            target.interface_sources,
            [PathBuf::from("/probe/prefix/src/initializer.cpp")]
        );
    }

    #[test]
    fn reads_includes_definitions_and_dependencies() {
        let target = fixture();
        assert!(
            target
                .includes
                .contains(&PathBuf::from("/probe/prefix/include"))
        );
        assert!(
            target
                .defines
                .contains(&("SMOKE_VALUE".to_owned(), Some("2".to_owned())))
        );
        assert!(target.defines.contains(&("SMOKE_FLAG".to_owned(), None)));
        assert_eq!(target.dependencies, ["inproject"]);
    }

    #[test]
    fn refuses_a_target_the_codemodel_lacks() {
        let reply = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/fileapi/reply");
        let refused = read_target(&reply, "absent").expect_err("no such target");
        assert_eq!(refused.to_string(), "the codemodel has no target `absent`");
    }

    #[test]
    fn splits_quoted_arguments() {
        assert_eq!(
            split(r#"-Wl,-rpath "/a dir/lib"  -lfoo"#),
            ["-Wl,-rpath", "/a dir/lib", "-lfoo"]
        );
    }
}
