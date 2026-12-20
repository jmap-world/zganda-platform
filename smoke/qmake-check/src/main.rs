// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Checks that CXX-Qt can detect Qt through the qmake that QMAKE names. CXX-Qt's build scripts
//! run `qmake -query QT_VERSION` with an empty environment and read a version from its output;
//! when that fails they report only "Could not find Qt". This program asks the same question in
//! the same way, through the same standard library. It also asks the host's qmake by itself,
//! given the file that names the variant's Qt, both with an empty environment and with the
//! inherited one, so that a failure shows which part fails. It prints every answer, then fails
//! unless QMAKE gave a version. Last it asks QMAKE where the host's tools and the variant's
//! libraries are, and fails unless the tools are under the prefix's `host/` and the libraries in
//! its `lib/`: CXX-Qt runs moc and the other tools from the host directories qmake reports, and
//! links the libraries qmake names.

use std::env::consts::EXE_SUFFIX;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

/// The directory of the prefix that holds the host's Qt, as the layers' prefix is documented to
/// be laid out: `host/` beside `bin/`. The layers' build scripts, which write that layout, are not
/// reachable from Rust, so the name is repeated here.
const HOST_DIR: &str = "host";

/// The file beside QMAKE that names the variant's Qt: on Windows `bin/qmake.exe` is a copy of the
/// host's qmake, which the layers' patch of qtbase makes read `qt.conf` from its own directory;
/// elsewhere `bin/qmake` is a wrapper that passes `target_qt.conf` to the host's qmake.
const CONF: &str = if cfg!(windows) {
    "qt.conf"
} else {
    "target_qt.conf"
};

/// One question to a program: what it is, and whether it runs with an empty environment.
struct Query {
    program: PathBuf,
    args: Vec<OsString>,
    clear_env: bool,
}

/// What a program answered, or the error that kept it from starting.
enum Answer {
    NotStarted(std::io::Error),
    Finished {
        code: Option<i32>,
        stdout: String,
        stderr: String,
    },
}

impl Query {
    fn describe(&self) -> String {
        let mut text = String::new();
        if self.clear_env {
            text.push_str("(empty environment) ");
        } else {
            text.push_str("(inherited environment) ");
        }
        text.push_str(&self.program.display().to_string());
        for arg in &self.args {
            text.push(' ');
            text.push_str(&arg.to_string_lossy());
        }
        text
    }

    /// Runs the program as CXX-Qt runs qmake: arguments, then `env_clear` when asked, then
    /// `output`.
    fn ask(&self) -> Answer {
        let mut command = Command::new(&self.program);
        command.args(&self.args);
        if self.clear_env {
            command.env_clear();
        }
        match command.output() {
            Err(error) => Answer::NotStarted(error),
            Ok(output) => Answer::Finished {
                code: output.status.code(),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            },
        }
    }
}

impl Answer {
    /// The version CXX-Qt would read: the trimmed output, when the program succeeded and printed
    /// a version.
    fn version(&self) -> Option<&str> {
        match self {
            Self::Finished {
                code: Some(0),
                stdout,
                ..
            } if is_version(stdout.trim()) => Some(stdout.trim()),
            Self::NotStarted(_) | Self::Finished { .. } => None,
        }
    }

    fn describe(&self) -> String {
        match self {
            // The error's text holds the OS's message and its error code, which tell apart
            // failures that share a kind, such as a missing file and a missing directory on
            // Windows.
            Self::NotStarted(error) => format!("  could not start: {error}\n"),
            Self::Finished {
                code,
                stdout,
                stderr,
            } => {
                let mut text = String::new();
                match code {
                    // Windows reports failures such as a missing DLL as NTSTATUS codes, which
                    // are read in hexadecimal.
                    Some(code) => {
                        let raw = u32::from_ne_bytes(code.to_ne_bytes());
                        let _ = writeln!(text, "  exit code: {code} ({raw:#010x})");
                    }
                    None => text.push_str("  exit code: none, ended by a signal\n"),
                }
                let _ = writeln!(text, "  stdout: {stdout:?}");
                let _ = writeln!(text, "  stderr: {stderr:?}");
                text
            }
        }
    }
}

/// Whether `text` is a version of three numbers, such as `6.12.1`, which is what Qt's qmake
/// prints for `QT_VERSION` and what CXX-Qt parses.
fn is_version(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

/// The questions to ask: QMAKE as CXX-Qt asks it, then the host's qmake, given the file beside
/// QMAKE that names the variant's Qt, with an empty and with the inherited environment.
fn queries(qmake: &Path) -> Vec<Query> {
    let query = || vec![OsString::from("-query"), OsString::from("QT_VERSION")];
    let mut list = vec![Query {
        program: qmake.to_path_buf(),
        args: query(),
        clear_env: true,
    }];
    if let Some(bin) = qmake.parent() {
        let host = bin
            .join("..")
            .join(HOST_DIR)
            .join("bin")
            .join(format!("qmake{EXE_SUFFIX}"));
        let mut args = vec![OsString::from("-qtconf"), bin.join(CONF).into_os_string()];
        args.extend(query());
        for clear_env in [true, false] {
            list.push(Query {
                program: host.clone(),
                args: args.clone(),
                clear_env,
            });
        }
    }
    list
}

fn main() -> ExitCode {
    let Some(qmake) = std::env::var_os("QMAKE") else {
        eprintln!("qmake check: QMAKE is not set, so CXX-Qt cannot be pointed at the layers' Qt");
        return ExitCode::FAILURE;
    };
    let qmake = PathBuf::from(qmake);
    let answers: Vec<(Query, Answer)> = queries(&qmake)
        .into_iter()
        .map(|query| {
            let answer = query.ask();
            (query, answer)
        })
        .collect();
    for (query, answer) in &answers {
        eprint!("qmake check: {}\n{}", query.describe(), answer.describe());
    }
    let version = answers.first().and_then(|(_, answer)| answer.version());
    eprintln!("qmake check: {}", verdict(&qmake, version));
    if version.is_none() {
        return ExitCode::FAILURE;
    }
    let faults = check_paths(&qmake);
    for fault in &faults {
        eprintln!("qmake check: {fault}");
    }
    if faults.is_empty() {
        eprintln!(
            "qmake check: QMAKE reports the host's tools under host/ and the libraries in lib/"
        );
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// Where a directory qmake reports must be, relative to the prefix that holds QMAKE's `bin/`.
#[derive(Clone, Copy)]
enum Place {
    /// In or under the prefix's `host/`.
    UnderHost,
    /// The prefix's `lib/` itself.
    Lib,
}

/// The directories qmake reports that CXX-Qt reads, and where each must be.
const PLACES: [(&str, Place); 3] = [
    ("QT_HOST_BINS", Place::UnderHost),
    ("QT_HOST_LIBEXECS", Place::UnderHost),
    ("QT_INSTALL_LIBS", Place::Lib),
];

/// Whether `reported`, a directory qmake gave for `property`, is where `place` says, given the
/// prefix. Both paths are canonical, so that a link or another spelling of the same directory
/// compares equal.
fn judge(property: &str, reported: &Path, place: Place, prefix: &Path) -> Result<(), String> {
    let (expected, fits) = match place {
        Place::UnderHost => {
            let host = prefix.join(HOST_DIR);
            let fits = reported.starts_with(&host);
            (host, fits)
        }
        Place::Lib => {
            let lib = prefix.join("lib");
            let fits = reported == lib;
            (lib, fits)
        }
    };
    if fits {
        return Ok(());
    }
    let relation = match place {
        Place::UnderHost => "is not under",
        Place::Lib => "is not",
    };
    Err(format!(
        "QMAKE gives {property} as {}, which {relation} {}",
        reported.display(),
        expected.display()
    ))
}

/// Asks QMAKE, with an empty environment, for each directory of `PLACES`, and returns a line
/// for each that is missing or out of place.
fn check_paths(qmake: &Path) -> Vec<String> {
    let Some(prefix) = qmake.parent().and_then(Path::parent) else {
        return vec![format!("{} lies in no prefix's bin/", qmake.display())];
    };
    let prefix = match std::fs::canonicalize(prefix) {
        Ok(prefix) => prefix,
        Err(error) => return vec![format!("cannot resolve {}: {error}", prefix.display())],
    };
    let mut faults = Vec::new();
    for (property, place) in PLACES {
        let query = Query {
            program: qmake.to_path_buf(),
            args: vec![OsString::from("-query"), OsString::from(property)],
            clear_env: true,
        };
        let answer = query.ask();
        let Answer::Finished {
            code: Some(0),
            stdout,
            ..
        } = &answer
        else {
            faults.push(format!(
                "{} gave no {property}:\n{}",
                query.describe(),
                answer.describe()
            ));
            continue;
        };
        let reported = stdout.trim();
        match std::fs::canonicalize(reported) {
            Err(error) => faults.push(format!("QMAKE gives {property} as {reported}: {error}")),
            Ok(reported) => {
                if let Err(fault) = judge(property, &reported, place, &prefix) {
                    faults.push(fault);
                }
            }
        }
    }
    faults
}

/// The one-line summary of the check, from the version QMAKE gave, if any.
fn verdict(qmake: &Path, version: Option<&str>) -> String {
    version.map_or_else(
        || {
            format!(
                "CXX-Qt cannot detect Qt: {} -query QT_VERSION, with an empty environment, gave no version",
                qmake.display()
            )
        },
        |version| format!("CXX-Qt can detect Qt {version} through {}", qmake.display()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_tools_must_be_under_host() {
        let prefix = Path::new("prefix");
        let host_bin = prefix.join(HOST_DIR).join("bin");
        assert!(judge("QT_HOST_BINS", &host_bin, Place::UnderHost, prefix).is_ok());
        let fault = judge(
            "QT_HOST_BINS",
            &prefix.join("bin"),
            Place::UnderHost,
            prefix,
        );
        assert!(fault.is_err_and(|text| text.contains("QT_HOST_BINS")));
    }

    #[test]
    fn the_libraries_must_be_the_prefixs_lib() {
        let prefix = Path::new("prefix");
        assert!(judge("QT_INSTALL_LIBS", &prefix.join("lib"), Place::Lib, prefix).is_ok());
        let in_host = prefix.join(HOST_DIR).join("lib");
        assert!(judge("QT_INSTALL_LIBS", &in_host, Place::Lib, prefix).is_err());
    }

    #[test]
    fn a_version_has_three_numbers() {
        assert!(is_version("6.12.1"));
        assert!(!is_version("6.12"));
        assert!(!is_version("**Unknown**"));
        assert!(!is_version("6.12.1-rc1"));
        assert!(!is_version(""));
    }

    #[test]
    fn a_zero_exit_code_without_a_version_is_no_version() {
        let answer = Answer::Finished {
            code: Some(0),
            stdout: "\r\n".to_owned(),
            stderr: String::new(),
        };
        assert_eq!(answer.version(), None);
    }

    #[test]
    fn the_version_is_read_without_its_line_end() {
        let answer = Answer::Finished {
            code: Some(0),
            stdout: "6.12.1\r\n".to_owned(),
            stderr: String::new(),
        };
        assert_eq!(answer.version(), Some("6.12.1"));
    }

    #[test]
    fn the_host_qmake_is_asked_with_the_conf_beside_qmake_both_ways() {
        let bin = Path::new("prefix").join("bin");
        let list = queries(&bin.join("qmake"));
        assert_eq!(list.len(), 3);
        assert!(list.first().is_some_and(|query| query.clear_env));
        let host = bin
            .join("..")
            .join(HOST_DIR)
            .join("bin")
            .join(format!("qmake{EXE_SUFFIX}"));
        let conf = bin.join(CONF).into_os_string();
        for (query, clear_env) in list.iter().skip(1).zip([true, false]) {
            assert_eq!(query.program, host);
            assert_eq!(query.clear_env, clear_env);
            assert_eq!(
                query.args,
                [
                    OsString::from("-qtconf"),
                    conf.clone(),
                    OsString::from("-query"),
                    OsString::from("QT_VERSION"),
                ]
            );
        }
    }
}
