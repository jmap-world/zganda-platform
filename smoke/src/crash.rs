// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! Prints the stack of a crash on Windows, where the system leaves no report of it in the output.

use std::backtrace::Backtrace;
use std::ffi::c_void;

/// The start of Windows' `EXCEPTION_RECORD`.
#[repr(C)]
struct ExceptionRecord {
    code: u32,
    _flags: u32,
    _record: *mut ExceptionRecord,
    address: *mut c_void,
}

/// Windows' `EXCEPTION_POINTERS`.
#[repr(C)]
struct ExceptionPointers {
    record: *const ExceptionRecord,
    _context: *const c_void,
}

type Filter = unsafe extern "system" fn(*const ExceptionPointers) -> i32;

/// Leaves the exception to Windows, which ends the process with the exception's code.
const EXCEPTION_CONTINUE_SEARCH: i32 = 0;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetUnhandledExceptionFilter(filter: Option<Filter>) -> Option<Filter>;
}

/// Runs on the thread that crashed, above the frames of the crash, so its own stack shows them.
unsafe extern "system" fn print_stack(pointers: *const ExceptionPointers) -> i32 {
    // SAFETY: Windows passes a filter pointers that are valid while it runs.
    let (code, address) = unsafe {
        let record = &*(*pointers).record;
        (record.code, record.address)
    };
    eprintln!("exception {code:#010x} at {address:p}");
    eprintln!("{}", Backtrace::force_capture());
    EXCEPTION_CONTINUE_SEARCH
}

/// Has every exception that nothing handles print its code and stack.
pub fn report() {
    // SAFETY: the filter has the signature Windows calls it with, and lives as long as the program.
    unsafe { SetUnhandledExceptionFilter(Some(print_stack)) };
}
