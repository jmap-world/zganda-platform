// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Never loaded. It names the QML modules the program reaches only at run time, so that
// qmlimportscanner links their static plugins: the Qt Quick Controls style chosen with
// QQuickStyle::setStyle and what it imports.
import QtQuick
import QtQuick.Controls
import QtQuick.Templates
import org.kde.desktop
import org.kde.desktop.private
import org.kde.qqc2desktopstyle.private
import org.kde.sonnet

Item {}
