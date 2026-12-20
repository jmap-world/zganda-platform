// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Temporary experiments on how cmd.exe runs a batch wrapper with an empty environment.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

const STAND_IN_FLAG: &str = "-qtconf";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some(STAND_IN_FLAG) {
        for arg in &args {
            println!("{arg}");
        }
        return ExitCode::SUCCESS;
    }
    if cfg!(windows) {
        experiments();
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

fn normal(path: &Path) -> PathBuf {
    path.components().collect()
}

fn setup(name: &str, text: &str) -> PathBuf {
    let root = normal(Path::new(env!("CARGO_TARGET_TMPDIR"))).join(name);
    let _ = std::fs::remove_dir_all(&root);
    let bin = root.join("bin");
    let host_bin = root.join("host").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&host_bin).unwrap();
    let me = std::env::current_exe().unwrap();
    std::fs::copy(&me, host_bin.join("qmake.exe")).unwrap();
    std::fs::copy(&me, bin.join("stand-in.exe")).unwrap();
    std::fs::write(bin.join("target_qt.conf"), "[Paths]\r\n").unwrap();
    let wrapper = bin.join("qmake.bat");
    std::fs::write(&wrapper, text).unwrap();
    wrapper
}

fn show(name: &str, command: &mut Command) {
    match command.output() {
        Err(error) => eprintln!("[{name}] could not start: {error}"),
        Ok(output) => eprintln!(
            "[{name}] exit {:?} stdout {:?} stderr {:?}",
            output.status.code(),
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        ),
    }
}

const EXACT: &str =
    "@echo off\r\n\"%~dp0..\\host\\bin\\qmake.exe\" -qtconf \"%~dp0target_qt.conf\" %*\r\n";

fn run_bat(name: &str, text: &str, clear: bool, extra: &[(&str, &str)]) {
    let wrapper = setup(name, text);
    let mut command = Command::new(&wrapper);
    command.args(["-query", "QT_VERSION"]);
    if clear {
        command.env_clear();
    }
    for (key, value) in extra {
        command.env(key, value);
    }
    show(name, &mut command);
}

fn experiments() {
    eprintln!("tmp {}", env!("CARGO_TARGET_TMPDIR"));
    eprintln!("arch {}", std::env::consts::ARCH);
    eprintln!("PROCESSOR_ARCHITECTURE {:?}", std::env::var("PROCESSOR_ARCHITECTURE"));
    eprintln!("ComSpec {:?}", std::env::var("ComSpec"));
    run_bat("exact-clear", EXACT, true, &[]);
    run_bat("exact-foo", EXACT, true, &[("FOO", "1")]);
    run_bat("exact-windir", EXACT, true, &[("windir", "C:\\Windows")]);
    run_bat("exact-systemdrive", EXACT, true, &[("SystemDrive", "C:")]);
    run_bat("exact-comspec", EXACT, true, &[("ComSpec", "C:\\Windows\\system32\\cmd.exe")]);
    run_bat("exact-systemroot-lower", EXACT, true, &[("systemroot", "C:\\Windows")]);
    run_bat("exact-systemroot-bogus", EXACT, true, &[("SystemRoot", "D:\\nowhere")]);
    let cmd_file = setup("dot-cmd", EXACT).with_extension("cmd");
    std::fs::write(&cmd_file, EXACT).unwrap();
    show("dot-cmd", Command::new(&cmd_file).args(["-query", "QT_VERSION"]).env_clear());
    let wrapper = setup("cmd-direct", EXACT);
    let bin = wrapper.parent().unwrap().to_path_buf();
    let exe = bin.join("stand-in.exe");
    show(
        "cmd-direct-exe",
        Command::new("C:\\Windows\\System32\\cmd.exe")
            .args(["/d", "/c"])
            .arg(&exe)
            .args(["-qtconf", "x"])
            .env_clear(),
    );
    show(
        "cmd-direct-echo",
        Command::new("C:\\Windows\\System32\\cmd.exe")
            .args(["/d", "/c", "echo", "hi"])
            .env_clear(),
    );
    show(
        "cmd-direct-bat",
        Command::new("C:\\Windows\\System32\\cmd.exe")
            .args(["/d", "/c"])
            .arg(&wrapper)
            .args(["-query", "QT_VERSION"])
            .env_clear(),
    );
    show(
        "exe-direct-clear",
        Command::new(&exe).args(["-qtconf", "x"]).env_clear(),
    );
}
