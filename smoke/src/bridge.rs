// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

//! The QObject the window shows, written in Rust, and the C++ the checks call. Each C++ check
//! returns an empty string when it passes, and the reason when it fails.

use cxx_qt_lib::QString;

#[cxx_qt::bridge]
pub mod ffi {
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

        /// Creates the application, with the Breeze style and the org.kde.desktop Quick style.
        fn smoke_start() -> String;
        fn smoke_window() -> String;
        fn smoke_import(uri: &str) -> String;
        fn smoke_image(path: &str, width: i32, height: i32) -> String;
        fn smoke_pdf(path: &str) -> String;
        fn smoke_video(path: &str, width: i32, height: i32) -> String;
        fn smoke_audio(path: &str) -> String;
        fn smoke_qml_network() -> String;
        fn smoke_translations(prefix: &str) -> String;
        fn smoke_qml_aot() -> String;
        /// Each static plugin as its class, its keys joined by commas, and whether it gave an
        /// instance (`1` or `0`), separated by tabs.
        fn smoke_static_plugins() -> Vec<String>;
        /// Flushes the C runtime's standard output, which Rust's exit does not flush on Windows.
        fn smoke_finish();
    }

    unsafe extern "C++" {
        include!("desktop.h");

        fn smoke_desktop_map() -> String;
        fn smoke_desktop_dark() -> String;
        fn smoke_desktop_file_dialog() -> String;
        fn smoke_desktop_fonts() -> String;
        /// What the check read, then the reason it failed, empty when it passed.
        fn smoke_desktop_theme() -> Vec<String>;
        /// What the check read, then the reason it failed, empty when it passed.
        fn smoke_desktop_decoration() -> Vec<String>;
        /// What the check read, then the reason it failed, empty when it passed.
        fn smoke_desktop_activation() -> Vec<String>;
    }
}

pub struct GreeterRust {
    greeting: QString,
}

impl Default for GreeterRust {
    fn default() -> Self {
        Self {
            greeting: QString::from("A QObject written in Rust"),
        }
    }
}
