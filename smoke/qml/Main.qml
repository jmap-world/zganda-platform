// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// The `window` check's window: Kirigami, a Kirigami Addons form drawn by the org.kde.desktop
// style, an icon from the theme, an action of a collection and a QObject written in Rust.
import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kirigami.actioncollection as AC
import org.kde.kirigamiaddons.formcard as FormCard
import org.zganda.smoke

Kirigami.ApplicationWindow {
    id: root

    // Read by the check: the class of the Kirigami theme in use.
    property string themeClass: String(Kirigami.Theme)
    // Read by the check: the text the action takes from the collection it names.
    property string actionText: openAction.text

    width: 640
    height: 480
    visible: true
    title: "smoke"

    Greeter {
        id: greeter
    }

    AC.ActionCollectionManager {
        pageRow: root.pageStack

        AC.ActionCollection {
            name: "smoke"

            AC.ActionData {
                name: "open"
                text: "Open"
                icon.name: "document-open"
                defaultShortcut: "Ctrl+O"
            }
        }
    }

    Kirigami.Action {
        id: openAction

        AC.ActionCollection.collection: "smoke"
        AC.ActionCollection.action: "open"
    }

    pageStack.initialPage: FormCard.FormCardPage {
        title: "smoke"

        FormCard.FormHeader {
            title: greeter.greeting
        }

        FormCard.FormCard {
            objectName: "formCard"

            FormCard.FormTextDelegate {
                text: greeter.greeting
                description: root.themeClass
            }
            FormCard.FormSwitchDelegate {
                text: "Switch"
                checked: true
            }
            FormCard.FormButtonDelegate {
                text: "Open"
                icon.name: "document-open"
            }
        }

        QQC2.Button {
            text: "Button"
        }
    }
}
