// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

use cxx_qt_lib::QString;

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        #[qobject]
        #[qml_element]
        #[qproperty(QString, greeting)]
        type Greeter = super::GreeterRust;
    }

    unsafe extern "C++" {
        include!("app.h");
        /// Runs the application; returns the process exit code.
        fn hello_run() -> i32;
    }
}

pub struct GreeterRust {
    greeting: QString,
}

impl Default for GreeterRust {
    fn default() -> Self {
        Self {
            greeting: QString::from("Hello from Rust, with Qt and KDE linked statically"),
        }
    }
}
