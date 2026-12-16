// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Never loaded. It names the QML modules the program reaches only at run time, through the Qt
// Quick Controls style chosen with QQuickStyle::setStyle and what that style imports, so that
// the program's own needs are written down. While the probe's generated list imports every
// installed module, qmlimportscanner links these through that list too.
import QtQuick
import QtQuick.Controls
import QtQuick.Templates
import org.kde.desktop
import org.kde.desktop.private
import org.kde.qqc2desktopstyle.private
import org.kde.sonnet

Item {}
