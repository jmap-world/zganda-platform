// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#pragma once

// What the checks of app.cpp and desktop.cpp share: the conversions between Qt's and Rust's
// strings, the wait on the event loop, and the messages Qt logged.

#include "rust/cxx.h"

#include <QCoreApplication>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QList>
#include <QQmlError>
#include <QString>
#include <QStringList>
#include <QTimer>

namespace smoke {

// How long a check waits for something that happens in the event loop: a window's first frame,
// a decoded frame or buffer, a failed load, an answer over D-Bus. Each takes well under a second;
// the limit only ends a check that would otherwise never end.
constexpr int WAIT_MS = 30000;

rust::String toRust(const QString &text);
QString qstring(rust::Str text);
QString qmlErrors(const QList<QQmlError> &errors);

// The messages Qt logged in the category `qt.qpa.theme`, which says which platform theme it
// created when that category's debug messages are enabled.
QStringList themeMessages();

// Runs the event loop until `done` holds, or the limit passes. Returns whether `done` held.
template <typename Done> bool waitFor(Done done)
{
    QTimer tick;
    tick.start(20);
    QElapsedTimer elapsed;
    elapsed.start();
    while (!done()) {
        if (elapsed.elapsed() > WAIT_MS) {
            return false;
        }
        QCoreApplication::processEvents(QEventLoop::WaitForMoreEvents);
    }
    return true;
}

} // namespace smoke
