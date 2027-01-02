// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! The checks, what each expects, and the files each reads.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use crate::bridge::ffi;

/// One check the program runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Check {
    Window,
    Imports,
    Images,
    Pdf,
    Media,
    QmlNetwork,
    Translations,
    QmlAot,
    Plugins,
    /// The Windows variants hold no gettext programs.
    #[cfg(target_os = "macos")]
    Gettext,
}

/// The checks `all` runs: every check.
const ALL: &[Check] = &[
    Check::Window,
    Check::Imports,
    Check::Images,
    Check::Pdf,
    Check::Media,
    Check::QmlNetwork,
    Check::Translations,
    Check::QmlAot,
    Check::Plugins,
    #[cfg(target_os = "macos")]
    Check::Gettext,
];

/// The image fixtures and the size each decodes to: 32 by 24, so that a transposed decode fails.
const IMAGES: [(&str, i32, i32); 11] = [
    ("image.png", 32, 24),
    ("image.jpg", 32, 24),
    ("image.webp", 32, 24),
    ("image.tiff", 32, 24),
    ("image.avif", 32, 24),
    ("image.heic", 32, 24),
    ("image.jxl", 32, 24),
    ("image.jp2", 32, 24),
    ("image.exr", 32, 24),
    ("image.dng", 32, 24),
    ("image.svg", 32, 24),
];

/// The video fixtures, one second each, and their frame size.
const VIDEOS: [(&str, i32, i32); 2] = [("video-av1.mp4", 64, 48), ("video-h264.mp4", 64, 48)];

const AUDIO: &str = "audio.opus";
const PDF: &str = "document.pdf";

/// The plugin keys every static build must hold on this system: the platform integrations and
/// their parts, the platform themes and the input methods.
fn expected_keys() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["cocoa", "offscreen"]
    } else {
        &["windows", "offscreen"]
    }
}

/// The classes of KDE's Qt plugins, which must be linked and give an instance.
fn expected_classes() -> &'static [&'static str] {
    &["StylePlugin", "KirigamiPlasmaFactory", "KIconEnginePlugin"]
}

/// The directories the checks read.
pub struct Places {
    prefix: PathBuf,
    fixtures: PathBuf,
}

impl Places {
    pub fn from_env() -> Result<Self, String> {
        let dir = |name: &str| {
            std::env::var_os(name)
                .map(PathBuf::from)
                .ok_or_else(|| format!("{name} is not set"))
        };
        Ok(Self {
            prefix: dir("SMOKE_PREFIX")?,
            fixtures: dir("SMOKE_FIXTURES")?,
        })
    }

    fn fixture(&self, name: &str) -> String {
        self.fixtures.join(name).to_string_lossy().into_owned()
    }
}

/// The checks the arguments name, once each, in the order of `ALL`.
pub fn select(args: &[String]) -> Result<Vec<Check>, String> {
    if args.is_empty() {
        return Err(format!(
            "usage: smoke all | <check>…; the checks: {}",
            names()
        ));
    }
    let mut chosen = BTreeSet::new();
    for arg in args {
        if arg == "all" {
            chosen.extend(0..ALL.len());
        } else if let Some(index) = ALL.iter().position(|check| check.name() == arg) {
            chosen.insert(index);
        } else {
            return Err(format!("no check `{arg}`; the checks: {}", names()));
        }
    }
    Ok(chosen
        .into_iter()
        .map(|index| ALL[index])
        .collect())
}

fn names() -> String {
    ALL.iter()
        .map(|check| check.name())
        .collect::<Vec<_>>()
        .join(", ")
}

/// A check's result from C++: empty when it passed.
fn verdict(reason: String) -> Result<(), String> {
    if reason.is_empty() {
        Ok(())
    } else {
        Err(reason)
    }
}

/// Every failure of a list of results, joined; none when all passed.
fn all(results: impl IntoIterator<Item = Result<(), String>>) -> Result<(), String> {
    let failures: Vec<String> = results.into_iter().filter_map(Result::err).collect();
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

impl Check {
    pub fn name(self) -> &'static str {
        match self {
            Check::Window => "window",
            Check::Imports => "imports",
            Check::Images => "images",
            Check::Pdf => "pdf",
            Check::Media => "media",
            Check::QmlNetwork => "qml-network",
            Check::Translations => "translations",
            Check::QmlAot => "qml-aot",
            Check::Plugins => "plugins",
            #[cfg(target_os = "macos")]
            Check::Gettext => "gettext",
        }
    }

    /// Names the file the check decodes next, since a decoder that crashes cannot be reported by
    /// the check itself.
    fn started(self, file: &str) {
        println!("run {}: {file}", self.name());
    }

    pub fn run(self, places: &Places) -> Result<(), String> {
        match self {
            Check::Window => verdict(ffi::smoke_window()),
            Check::Imports => imports(&places.prefix),
            Check::Images => all(IMAGES.iter().map(|&(name, width, height)| {
                self.started(name);
                verdict(ffi::smoke_image(&places.fixture(name), width, height))
                    .map_err(|reason| format!("{name}: {reason}"))
            })),
            Check::Pdf => verdict(ffi::smoke_pdf(&places.fixture(PDF))),
            Check::Media => all(VIDEOS
                .iter()
                .map(|&(name, width, height)| {
                    self.started(name);
                    verdict(ffi::smoke_video(&places.fixture(name), width, height))
                        .map_err(|reason| format!("{name}: {reason}"))
                })
                .chain(std::iter::once_with(|| {
                    self.started(AUDIO);
                    verdict(ffi::smoke_audio(&places.fixture(AUDIO)))
                        .map_err(|reason| format!("{AUDIO}: {reason}"))
                }))),
            Check::QmlNetwork => verdict(ffi::smoke_qml_network()),
            Check::Translations => {
                verdict(ffi::smoke_translations(&places.prefix.to_string_lossy()))
            }
            Check::QmlAot => verdict(ffi::smoke_qml_aot()),
            Check::Plugins => plugins(),
            #[cfg(target_os = "macos")]
            Check::Gettext => crate::gettext::check(&places.prefix),
        }
    }
}

/// The module a qmldir file declares in its `module` line.
fn module_of(qmldir: &str) -> Option<&str> {
    qmldir
        .lines()
        .find_map(|line| line.strip_prefix("module "))
        .map(str::trim)
}

/// The modules a QML file imports: those its `import` lines name, which come before its first
/// object, and not the files and directories they quote.
fn imported_modules(qml: &str) -> Vec<&str> {
    let mut modules = Vec::new();
    let mut rest = qml.trim_start();
    loop {
        let end = if rest.starts_with("/*") {
            rest.find("*/").map(|at| at + "*/".len())
        } else if ["//", "import ", "pragma "]
            .iter()
            .any(|start| rest.starts_with(start))
        {
            rest.find('\n')
        } else {
            return modules;
        };
        let (line, after) = rest.split_at(end.unwrap_or(rest.len()));
        modules.extend(
            line.strip_prefix("import ")
                .and_then(|names| names.split_whitespace().next())
                .map(|name| name.trim_end_matches(';'))
                .filter(|name| !name.starts_with(['"', '\''])),
        );
        rest = after.trim_start();
    }
}

/// Every qmldir and QML file under `dir`, in a stable order. Qt's `designer` directories are left
/// out: only Qt's visual designers load their files, which import a module of their own.
fn qml_files(dir: &Path, found: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries =
        std::fs::read_dir(dir).map_err(|e| format!("cannot list {}: {e}", dir.display()))?;
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name != "designer") {
                qml_files(&path, found)?;
            }
        } else if path.file_name().is_some_and(|name| name == "qmldir")
            || path.extension().is_some_and(|extension| extension == "qml")
        {
            found.push(path);
        }
    }
    Ok(())
}

/// Imports each QML module installed under the prefix's `qml` directory, and each that an
/// installed QML file imports. Importing a module loads none of its types' files, so a module
/// that only such a file needs is missed unless it is imported by itself.
fn imports(prefix: &Path) -> Result<(), String> {
    let mut found = Vec::new();
    qml_files(&prefix.join("qml"), &mut found)?;
    // Each module, and a file that declares or imports it.
    let mut modules = BTreeMap::new();
    for path in &found {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        let named = if path.file_name().is_some_and(|name| name == "qmldir") {
            module_of(&text).into_iter().collect()
        } else {
            imported_modules(&text)
        };
        for module in named {
            modules.entry(module.to_owned()).or_insert(path);
        }
    }
    if modules.is_empty() {
        return Err(format!(
            "no QML module under {}",
            prefix.join("qml").display()
        ));
    }
    all(modules.iter().map(|(module, path)| {
        verdict(ffi::smoke_import(module))
            .map_err(|reason| format!("{reason} (named by {})", path.display()))
    }))
}

/// Refuses a build that lacks a plugin key of this system or one of KDE's plugins.
fn plugins() -> Result<(), String> {
    let mut keys = BTreeSet::new();
    let mut classes = BTreeSet::new();
    for entry in ffi::smoke_static_plugins() {
        let mut fields = entry.split('\t');
        let (Some(class), Some(plugin_keys), Some(instance)) =
            (fields.next(), fields.next(), fields.next())
        else {
            return Err(format!("unreadable plugin entry `{entry}`"));
        };
        keys.extend(
            plugin_keys
                .split(',')
                .filter(|key| !key.is_empty())
                .map(str::to_owned),
        );
        if instance == "1" {
            classes.insert(class.to_owned());
        }
    }
    let missing_keys: Vec<&str> = expected_keys()
        .iter()
        .copied()
        .filter(|key| !keys.contains(*key))
        .collect();
    let missing_classes: Vec<&str> = expected_classes()
        .iter()
        .copied()
        .filter(|class| !classes.contains(*class))
        .collect();
    if missing_keys.is_empty() && missing_classes.is_empty() {
        return Ok(());
    }
    Err(format!(
        "missing plugin keys: {}; missing or failed plugins: {}",
        missing_keys.join(", "),
        missing_classes.join(", ")
    ))
}
