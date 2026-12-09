// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Links the instrumented C++ archive and LLVM's static libc++ named by the environment.
fn main() {
    println!("cargo:rerun-if-env-changed=OOB_LIB_DIR");
    println!("cargo:rerun-if-env-changed=LIBCXX_DIR");
    let oob = std::env::var("OOB_LIB_DIR").expect("OOB_LIB_DIR names the C++ archive's directory");
    let libcxx = std::env::var("LIBCXX_DIR").expect("LIBCXX_DIR names libc++.a's directory");
    println!("cargo:rustc-link-search=native={oob}");
    println!("cargo:rustc-link-search=native={libcxx}");
    println!("cargo:rustc-link-lib=static=oob");
    println!("cargo:rustc-link-lib=static=c++");
    println!("cargo:rustc-link-lib=static=c++abi");
}
