// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// The Linux desktop checks: each runs in a program started for it alone, under a headless
// Wayland compositor, with a mock of xdg-desktop-portal on a private session bus. The mock is
// python-dbusmock's, so its control interface, org.freedesktop.DBus.Mock, changes its settings
// and lists the calls it received.

#include "desktop.h"
#include "support.h"

#include <QtGlobal>

#if defined(Q_OS_LINUX)
#include <KWaylandExtras>
#include <KWindowSystem>
#include <QDBusArgument>
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusVariant>
#include <QFont>
#include <QFontDatabase>
#include <QFontInfo>
#include <QFuture>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QStyleHints>
#include <QUrl>

#include <QtGui/private/qguiapplication_p.h>
#include <QtWaylandClient/private/qwaylandabstractdecoration_p.h>
#include <QtWaylandClient/private/qwaylandwindow_p.h>
#include <qpa/qplatformdialoghelper.h>
#include <qpa/qplatformtheme.h>

#include <cstring>
#include <memory>
#include <typeinfo>
#endif

using smoke::toRust;

namespace {

rust::Vec<rust::String> reading(const QString &value, const QString &reason)
{
    rust::Vec<rust::String> out;
    out.push_back(toRust(value));
    out.push_back(toRust(reason));
    return out;
}

#if defined(Q_OS_LINUX)

using smoke::qmlErrors;
using smoke::waitFor;

const QString PORTAL = QStringLiteral("org.freedesktop.portal.Desktop");
const QString PORTAL_PATH = QStringLiteral("/org/freedesktop/portal/desktop");
const QString MOCK = QStringLiteral("org.freedesktop.DBus.Mock");

// The program's main window, loaded and shown, once it is exposed and has drawn a frame.
struct Shown {
    std::unique_ptr<QQmlApplicationEngine> engine;
    QQuickWindow *window = nullptr;
    QString reason;
};

Shown showMain()
{
    Shown shown;
    if (QGuiApplication::platformName() != QLatin1String("wayland")) {
        shown.reason = QStringLiteral("the platform is %1, not wayland").arg(QGuiApplication::platformName());
        return shown;
    }
    shown.engine = std::make_unique<QQmlApplicationEngine>();
    QList<QQmlError> warnings;
    QObject::connect(shown.engine.get(), &QQmlApplicationEngine::warnings,
                     [&warnings](const QList<QQmlError> &list) { warnings.append(list); });
    shown.engine->loadFromModule("org.zganda.smoke", "Main");
    if (shown.engine->rootObjects().isEmpty()) {
        shown.reason = QStringLiteral("the window did not load: ") + qmlErrors(warnings);
        return shown;
    }
    shown.window = qobject_cast<QQuickWindow *>(shown.engine->rootObjects().constFirst());
    if (shown.window == nullptr) {
        shown.reason = QStringLiteral("the root object is not a window");
        return shown;
    }
    bool framed = false;
    QObject::connect(shown.window, &QQuickWindow::frameSwapped, shown.window, [&framed]() { framed = true; });
    QQuickWindow *window = shown.window;
    if (!waitFor([&]() { return window->isExposed() && framed; })) {
        shown.reason = QStringLiteral("the window was not exposed and drew no frame");
    }
    return shown;
}

// Calls a method of the mock portal and returns its reply, which is an error message when the
// call failed.
QDBusMessage callPortal(const QString &interface, const QString &method, const QVariantList &args)
{
    QDBusMessage message = QDBusMessage::createMethodCall(PORTAL, PORTAL_PATH, interface, method);
    message.setArguments(args);
    return QDBusConnection::sessionBus().call(message);
}

// Whether the mock portal has received a call of `method` since its call log was cleared.
bool portalReceived(const QString &method)
{
    const QDBusMessage reply = callPortal(MOCK, QStringLiteral("GetMethodCalls"), {method});
    if (reply.type() != QDBusMessage::ReplyMessage || reply.arguments().isEmpty()) {
        return false;
    }
    const QDBusArgument calls = reply.arguments().constFirst().value<QDBusArgument>();
    calls.beginArray();
    return !calls.atEnd();
}

// The name a decoration plugin is known by, from the class of the decoration it made:
// qtwayland's plugins name theirs QWayland<Name>Decoration.
QString decorationName(const QtWaylandClient::QWaylandAbstractDecoration &decoration)
{
    static const QRegularExpression pattern(QStringLiteral("QWayland(\\w+?)Decoration"));
    const QString type = QString::fromLatin1(typeid(decoration).name());
    const QRegularExpressionMatch match = pattern.match(type);
    if (!match.hasMatch()) {
        return type;
    }
    return match.captured(1).toLower();
}

// Whether the platform theme now makes portal file dialogs. Qt's portal theme asks the portal for
// the FileChooser's version without waiting, and until that answer is handled it makes its base
// theme's dialog instead, so a dialog opened earlier would not reach the portal. The theme keeps
// the version private; the class of the helper it makes is the observable result of knowing it.
// Making a helper has no effect beyond the object, which is deleted at once.
bool portalDialogReady()
{
    const QPlatformTheme *theme = QGuiApplicationPrivate::platformTheme();
    if (theme == nullptr) {
        return false;
    }
    const std::unique_ptr<QPlatformDialogHelper> helper(theme->createPlatformDialogHelper(QPlatformTheme::FileDialog));
    return helper != nullptr
        && std::strcmp(helper->metaObject()->className(), "QXdgDesktopPortalFileDialog") == 0;
}

#endif

#if !defined(Q_OS_LINUX)
const QString LINUX_ONLY = QStringLiteral("the desktop checks run on Linux alone");
#endif

} // namespace

rust::String smoke_desktop_map()
{
#if defined(Q_OS_LINUX)
    return toRust(showMain().reason);
#else
    return toRust(LINUX_ONLY);
#endif
}

rust::String smoke_desktop_dark()
{
#if defined(Q_OS_LINUX)
    QStyleHints *hints = QGuiApplication::styleHints();
    if (hints->colorScheme() != Qt::ColorScheme::Dark) {
        return toRust(QStringLiteral("the portal prefers dark, but the colour scheme is %1")
                          .arg(static_cast<int>(hints->colorScheme())));
    }
    // The portal's numbering: 2 prefers light.
    const QDBusMessage reply = callPortal(MOCK, QStringLiteral("ChangeSetting"),
                                          {QStringLiteral("org.freedesktop.appearance"), QStringLiteral("color-scheme"),
                                           QVariant::fromValue(QDBusVariant(QVariant::fromValue(2U)))});
    if (reply.type() != QDBusMessage::ReplyMessage) {
        return toRust(QStringLiteral("the mock portal did not change the setting: ") + reply.errorMessage());
    }
    if (!waitFor([hints]() { return hints->colorScheme() == Qt::ColorScheme::Light; })) {
        return toRust(QStringLiteral("the portal changed to light, but the colour scheme stayed %1")
                          .arg(static_cast<int>(hints->colorScheme())));
    }
    return {};
#else
    return toRust(LINUX_ONLY);
#endif
}

rust::String smoke_desktop_file_dialog()
{
#if defined(Q_OS_LINUX)
    const QDBusMessage cleared = callPortal(MOCK, QStringLiteral("ClearCalls"), {});
    if (cleared.type() != QDBusMessage::ReplyMessage) {
        return toRust(QStringLiteral("the mock portal's call log cannot be cleared: ") + cleared.errorMessage());
    }
    if (!waitFor(portalDialogReady)) {
        return toRust(QStringLiteral("the portal theme did not learn the FileChooser portal's version"));
    }
    QQmlEngine engine;
    QQmlComponent component(&engine);
    component.setData("import QtQuick\nimport QtQuick.Dialogs\n"
                      "Window { width: 320; height: 240; visible: true\n"
                      "    FileDialog { objectName: \"dialog\"; title: \"smoke\" } }\n",
                      QUrl(QStringLiteral("smoke:/file-dialog.qml")));
    std::unique_ptr<QObject> root(component.create());
    auto *window = qobject_cast<QQuickWindow *>(root.get());
    if (window == nullptr) {
        return toRust(QStringLiteral("the dialog's window does not load: ") + qmlErrors(component.errors()));
    }
    if (!waitFor([window]() { return window->isExposed(); })) {
        return toRust(QStringLiteral("the dialog's window was not exposed"));
    }
    QObject *dialog = window->findChild<QObject *>(QStringLiteral("dialog"));
    if (dialog == nullptr || !QMetaObject::invokeMethod(dialog, "open")) {
        return toRust(QStringLiteral("the FileDialog cannot be opened"));
    }
    const QString method = QStringLiteral("OpenFile");
    if (!waitFor([&method]() { return portalReceived(method); })) {
        return toRust(QStringLiteral("the FileDialog did not reach the portal's OpenFile"));
    }
    return {};
#else
    return toRust(LINUX_ONLY);
#endif
}

rust::String smoke_desktop_fonts()
{
#if defined(Q_OS_LINUX)
    QStringList failures;
    const QString installed = QStringLiteral("DejaVu Sans");
    if (!QFontDatabase::families().contains(installed)) {
        failures.append(QStringLiteral("fontconfig lists no %1").arg(installed));
    }
    // The user's fonts.conf makes this alias DejaVu Serif.
    const QString aliased = QFontInfo(QFont(QStringLiteral("zganda-test-alias"))).family();
    const QString wanted = QStringLiteral("DejaVu Serif");
    if (aliased != wanted) {
        failures.append(QStringLiteral("the user's alias gives %1, not %2").arg(aliased, wanted));
    }
    return toRust(failures.join(QStringLiteral("; ")));
#else
    return toRust(LINUX_ONLY);
#endif
}

rust::Vec<rust::String> smoke_desktop_theme()
{
#if defined(Q_OS_LINUX)
    // Qt's plugin factory names a theme it creates after the plugin's key; a theme Qt builds in,
    // such as its own KDE theme it falls back to when plasma-integration's plugin fails, has no
    // name. Both themes a desktop should get are plugins, so an empty name is a failure.
    const QPlatformTheme *theme = QGuiApplicationPrivate::platformTheme();
    if (theme == nullptr || theme->name().isEmpty()) {
        return reading({}, QStringLiteral("Qt created no platform theme from a plugin"));
    }
    return reading(theme->name(), {});
#else
    return reading({}, LINUX_ONLY);
#endif
}

rust::Vec<rust::String> smoke_desktop_decoration()
{
#if defined(Q_OS_LINUX)
    const Shown shown = showMain();
    if (!shown.reason.isEmpty()) {
        return reading({}, shown.reason);
    }
    auto *platformWindow = dynamic_cast<QtWaylandClient::QWaylandWindow *>(shown.window->handle());
    if (platformWindow == nullptr) {
        return reading({}, QStringLiteral("the window is not a Wayland window"));
    }
    const QtWaylandClient::QWaylandAbstractDecoration *decoration = platformWindow->decoration();
    if (decoration == nullptr) {
        return reading(QStringLiteral("none"), {});
    }
    return reading(decorationName(*decoration), {});
#else
    return reading({}, LINUX_ONLY);
#endif
}

rust::Vec<rust::String> smoke_desktop_activation()
{
#if defined(Q_OS_LINUX)
    if (!KWindowSystem::isPlatformWayland()) {
        return reading({}, QStringLiteral("KWindowSystem does not see the wayland platform"));
    }
    const Shown shown = showMain();
    if (!shown.reason.isEmpty()) {
        return reading({}, shown.reason);
    }
    QFuture<QString> token = KWaylandExtras::xdgActivationToken(shown.window, QStringLiteral("org.zganda.smoke"));
    if (!waitFor([&token]() { return token.isFinished(); })) {
        return reading({}, QStringLiteral("no activation token arrived, not even an empty one"));
    }
    // Only KWindowSystem's Wayland back end gives a token, and only where the compositor offers
    // xdg-activation; elsewhere the future holds an empty string.
    if (token.resultCount() > 0 && !token.result().isEmpty()) {
        return reading(QStringLiteral("token"), {});
    }
    return reading(QStringLiteral("empty"), {});
#else
    return reading({}, LINUX_ONLY);
#endif
}
