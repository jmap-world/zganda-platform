// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! `smoke <check>…` runs the named checks, or every offscreen check for `all`. It prints
//! `run <check>` before each, `run <check>: <file>` before each file the check decodes, and
//! `ok <check>` or `FAIL <check>: <reason>` after it, and `done` once all of them have run. It
//! exits with 1 when a check fails and 2 when it is used wrongly.
//!
//! The checks run in a second process of the same program. When a signal ends that process, or it
//! exits with a code other than 0, 1 and 2, as after a crash, the first one prints
//! `ended <status>` with the signal or the whole exit code. A library that ends the process with 0,
//! 1 or 2 is not told apart by its code: `done` is then missing, and so is the result of the check
//! that ran. A program that cannot start at all, such as for want of a DLL, prints nothing.
//!
//! It reads SMOKE_PREFIX, the directory the layers are unpacked in, and SMOKE_FIXTURES, the
//! directory of the files the checks decode.

mod bridge;
mod catalogues;
mod checks;
#[cfg(windows)]
mod crash;
#[cfg(target_os = "macos")]
mod gettext;

use std::path::Path;
use std::process::{Command, ExitCode};

/// Set in the process that runs the checks.
const CHILD: &str = "SMOKE_CHILD";

/// Runs the checks in a process of their own, in the language whose catalogues it puts beside the
/// program. An exit code of 0, 1 or 2, which the program itself uses, is passed on.
fn supervise() -> ExitCode {
    let status = std::env::current_exe().and_then(|program| {
        if let (Some(prefix), Some(dir)) = (std::env::var_os("SMOKE_PREFIX"), program.parent()) {
            catalogues::ship(Path::new(&prefix), dir)?;
        }
        Command::new(&program)
            .args(std::env::args_os().skip(1))
            .env(CHILD, "1")
            .env("LANGUAGE", catalogues::LANGUAGE)
            .status()
    });
    match status {
        Ok(status) => match status.code() {
            Some(code @ 0..=2) => ExitCode::from(code as u8),
            _ => {
                println!("ended {status}");
                ExitCode::FAILURE
            }
        },
        Err(e) => {
            eprintln!("smoke: cannot start the checks: {e}");
            ExitCode::FAILURE
        }
    }
}

fn main() -> ExitCode {
    if std::env::var_os(CHILD).is_none() {
        return supervise();
    }
    #[cfg(windows)]
    crash::report();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let selected = match checks::select(&args) {
        Ok(selected) => selected,
        Err(message) => {
            eprintln!("smoke: {message}");
            return ExitCode::from(2);
        }
    };
    let places = match checks::Places::from_env() {
        Ok(places) => places,
        Err(message) => {
            eprintln!("smoke: {message}");
            return ExitCode::from(2);
        }
    };
    let started = bridge::ffi::smoke_start();
    let mut failed = !started.is_empty();
    if failed {
        println!("FAIL start: {started}");
    } else {
        for check in selected {
            println!("run {}", check.name());
            match check.run(&places) {
                Ok(()) => println!("ok {}", check.name()),
                Err(reason) => {
                    failed = true;
                    println!("FAIL {}: {}", check.name(), reason.replace('\n', " "));
                }
            }
        }
    }
    bridge::ffi::smoke_finish();
    println!("done");
    if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
