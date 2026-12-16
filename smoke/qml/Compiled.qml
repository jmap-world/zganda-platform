// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Compiled ahead of time to C++ by qmlcachegen. Every binding is typed, so each is a compiled
// function; the `qml-aot` check reads `answer` and finds the compiled functions.
import QtQml

QtObject {
    property int base: 7
    property int answer: base * 6
}
