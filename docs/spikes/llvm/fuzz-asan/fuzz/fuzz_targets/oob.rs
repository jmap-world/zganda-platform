// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#![no_main]

use libfuzzer_sys::fuzz_target;

unsafe extern "C" {
    fn zganda_spike_oob(bytes: *const u8, len: usize) -> i32;
}

fuzz_target!(|data: &[u8]| {
    // SAFETY: the function reads `len` bytes from `bytes`, which `data` provides.
    let _ = unsafe { zganda_spike_oob(data.as_ptr(), data.len()) };
});
