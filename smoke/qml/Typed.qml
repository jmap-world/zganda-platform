// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Compiled by the qmlcachegen that CXX-Qt runs, which is given no import path. Its one binding
// uses a type of Kirigami, so it becomes a compiled function only when qmlcachegen finds the
// variant's QML modules by itself; the `qml-aot` check reads `answer` and finds the function.
import QtQml
import org.kde.kirigami as Kirigami

QtObject {
    property int answer: Kirigami.Units.gridUnit > 0 ? 42 : 0
}
