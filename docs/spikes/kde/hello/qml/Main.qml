// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kirigamiaddons.formcard as FormCard
import org.zganda.hello

Kirigami.ApplicationWindow {
    id: root
    objectName: "hello"
    width: 640
    height: 480
    visible: true
    title: "hello-kde"

    // Read by the C++ side after the first frames: which Kirigami theme class is in use.
    property string themeClass: String(Kirigami.Theme)

    Greeter {
        id: greeter
    }

    pageStack.initialPage: FormCard.FormCardPage {
        title: "Static KDE"

        FormCard.FormHeader {
            title: greeter.greeting
        }

        FormCard.FormCard {
            FormCard.FormTextDelegate {
                text: greeter.greeting
                description: "Kirigami theme: " + root.themeClass
            }
            FormCard.FormSwitchDelegate {
                text: "A switch"
                checked: true
            }
            FormCard.FormButtonDelegate {
                text: "A button"
                icon.name: "document-open"
            }
        }

        QQC2.Button {
            text: "Plain QQC2 button"
        }
    }
}
