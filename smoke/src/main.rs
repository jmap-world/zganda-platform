// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! `smoke <check>…` runs the named checks, or every offscreen check for `all`, and prints
//! `ok <check>` or `FAIL <check>: <reason>` for each. It exits with 1 when a check fails and 2 when
//! it is used wrongly. The Linux desktop checks are named one at a time, each in a program of its
//! own (see `desktop`).
//!
//! It reads SMOKE_PREFIX, the directory the layers are unpacked in, and SMOKE_FIXTURES, the
//! directory of the files the checks decode.

mod bridge;
mod checks;
mod desktop;

use std::process::ExitCode;

fn main() -> ExitCode {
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
    if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
