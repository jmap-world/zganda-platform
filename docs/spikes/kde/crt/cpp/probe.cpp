// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#include "probe.h"

#include <QCoreApplication>
#include <QDateTime>
#include <QString>
#include <QTimer>

#include <cstdio>
#include <stdexcept>
#include <string>

std::int32_t probe_run()
{
    static int argc = 1;
    static char name[] = "crt-probe";
    static char *argv[] = {name, nullptr};
    QCoreApplication app(argc, argv);
    std::string text = "std::string " + std::to_string(42);
    int caught = 0;
    try {
        throw std::runtime_error("thrown across the C++ runtime");
    } catch (const std::exception &error) {
        caught = std::string(error.what()).size() > 0 ? 1 : 0;
    }
    const QString qt = QStringLiteral("Qt %1, %2").arg(QString::fromLatin1(qVersion()), QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    std::printf("REPORT %s; %s; caught=%d\n", text.c_str(), qPrintable(qt), caught);
    // Rust's process::exit ends the process without flushing the C runtime's buffers.
    std::fflush(stdout);
    QTimer::singleShot(0, &app, [] { QCoreApplication::exit(0); });
    return app.exec() == 0 && caught == 1 ? 0 : 1;
}
