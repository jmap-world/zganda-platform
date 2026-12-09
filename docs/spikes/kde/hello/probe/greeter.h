// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#pragma once

#include <QObject>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>

// The C++ twin of the Rust Greeter, for the C++-only control program.
class Greeter : public QObject
{
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QString greeting READ greeting CONSTANT)

public:
    using QObject::QObject;
    QString greeting() const { return QStringLiteral("Hello from C++, with Qt and KDE linked statically"); }
};
