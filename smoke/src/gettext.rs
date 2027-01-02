// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Makes a catalogue with the layers' gettext programs, from a source file to its compiled form, as
//! a program that tests its interface in a made-up language does.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const SOURCE: &str = "Text { text: i18n(\"Hello\") }\n";
const TRANSLATED: &str = "Hell\u{f6}";

/// What a program of `bin` writes for `input`.
fn pipe(bin: &Path, program: &str, args: &[&str], input: &[u8]) -> Result<Vec<u8>, String> {
    let failed = |e: std::io::Error| format!("{program}: {e}");
    let mut child = Command::new(bin.join(program))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(failed)?;
    // Dropped at the end of the statement, which closes it.
    let written = child.stdin.take().expect("it is piped").write_all(input);
    let output = child.wait_with_output().map_err(failed)?;
    if !output.status.success() {
        return Err(format!("{program} ended with {}", output.status));
    }
    written.map_err(failed)?;
    Ok(output.stdout)
}

pub fn check(prefix: &Path) -> Result<(), String> {
    let bin = prefix.join("bin");
    // A file, not standard input: msgen aborts on the name xgettext gives that in a template.
    let source = std::env::temp_dir().join(format!("smoke-{}.qml", std::process::id()));
    std::fs::write(&source, SOURCE).map_err(|e| format!("{}: {e}", source.display()))?;
    let extract = ["--c++", "--kde", "--from-code=UTF-8", "-ki18n", "-o", "-"];
    let path = source.to_string_lossy();
    let template = pipe(&bin, "xgettext", &[&extract[..], &[&*path]].concat(), &[]);
    let _ = std::fs::remove_file(&source);
    let template = template?;
    let english = pipe(&bin, "msgen", &["-o", "-", "-"], &template)?;
    // msgen marks a catalogue of plain ASCII as such, and the next step puts other letters in.
    let english = String::from_utf8_lossy(&english).replace("charset=ASCII", "charset=UTF-8");
    let change = ["--keep-header", "-o", "-", "/usr/bin/sed", "-e", "s/o/\u{f6}/"];
    let changed = pipe(&bin, "msgfilter", &change, english.as_bytes())?;
    let compiled = pipe(&bin, "msgfmt", &["-o", "-", "-"], &changed)?;
    if compiled
        .windows(TRANSLATED.len())
        .any(|bytes| bytes == TRANSLATED.as_bytes())
    {
        Ok(())
    } else {
        Err(format!("the compiled catalogue does not hold {TRANSLATED}"))
    }
}
