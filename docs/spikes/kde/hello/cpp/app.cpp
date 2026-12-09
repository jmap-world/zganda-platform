// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// The application: a QApplication (the desktop style draws with a QStyle), the Breeze QStyle,
// the org.kde.desktop Qt Quick Controls style and a Kirigami window from the module
// org.zganda.hello. It reports what it found, saves a picture of the window and exits.
//
// Every plugin here is linked statically. Qt's own QML modules, Kirigami's and the desktop
// style's are imported by the `_init` object files that the CMake probe's link line carries.
// The plugins below are plain static libraries, not Qt plugin targets, so nothing on the link
// line imports them: Q_IMPORT_PLUGIN does.

#include "app.h"

#include <KIconTheme>
#include <QApplication>
#include <QByteArray>
#include <QFile>
#include <QIcon>
#include <QImage>
#include <QJsonObject>
#include <QPluginLoader>
#include <QQmlApplicationEngine>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QStyle>
#include <QStyleFactory>
#include <QTimer>
#include <QtPlugin>

#include <cstdio>
#include <cstring>
#include <typeinfo>

#include <QtGui/private/qguiapplication_p.h>
#include <qpa/qplatformtheme.h>

Q_IMPORT_PLUGIN(StylePlugin)          // Breeze's QStyle (Breeze::StylePlugin)
Q_IMPORT_PLUGIN(KirigamiPlasmaFactory) // Kirigami's platform plugin from qqc2-desktop-style
#if defined(HELLO_PLASMA_INTEGRATION)
Q_IMPORT_PLUGIN(KdePlatformThemePlugin) // plasma-integration's platform theme
#endif

namespace {

int g_warnings = 0;

void handler(QtMsgType type, const QMessageLogContext &, const QString &message)
{
    const char *kind = "info";
    switch (type) {
    case QtDebugMsg: kind = "debug"; break;
    case QtInfoMsg: kind = "info"; break;
    case QtWarningMsg: kind = "warning"; ++g_warnings; break;
    case QtCriticalMsg: kind = "critical"; ++g_warnings; break;
    case QtFatalMsg: kind = "fatal"; break;
    }
    std::fprintf(stderr, "[%s] %s\n", kind, message.toLocal8Bit().constData());
    std::fflush(stderr);
}

} // namespace

std::int32_t hello_run()
{
    qInstallMessageHandler(handler);
    static int argc = 1;
    static char name[] = "hello-kde";
    static char *argv[] = {name, nullptr};

    QQuickWindow::setGraphicsApi(QSGRendererInterface::Software);
    // Registers the Breeze icons compiled into KF6BreezeIcons as the fallback icon theme. In a
    // static build this call is also what pulls KIconThemes' start-up code into the program.
    KIconTheme::initTheme();
    QApplication app(argc, argv);

    int failures = 0;
    std::printf("REPORT platform=%s\n", qPrintable(QGuiApplication::platformName()));
    QPlatformTheme *theme = QGuiApplicationPrivate::platformTheme();
    const char *themeClass = theme != nullptr ? typeid(*theme).name() : "none";
    std::printf("REPORT platform-theme-class=%s name=%s\n", themeClass,
                theme != nullptr ? qPrintable(theme->name()) : "");
#if defined(HELLO_PLASMA_INTEGRATION)
    if (std::strstr(themeClass, "KdePlatformTheme") == nullptr) {
        std::printf("FAIL plasma-integration's platform theme is not in use\n");
        ++failures;
    }
#endif
    for (const QStaticPlugin &plugin : QPluginLoader::staticPlugins()) {
        std::printf("REPORT static-plugin=%s\n",
                    qPrintable(plugin.metaData().value(QStringLiteral("className")).toString()));
    }

    QStyle *breeze = QStyleFactory::create(QStringLiteral("Breeze"));
    if (breeze == nullptr) {
        std::printf("FAIL no Breeze QStyle; styles: %s\n",
                    qPrintable(QStyleFactory::keys().join(QLatin1Char(','))));
        ++failures;
    } else {
        QApplication::setStyle(breeze);
    }
    std::printf("REPORT qstyle=%s\n", qPrintable(QApplication::style()->name()));
    const QIcon icon = QIcon::fromTheme(QStringLiteral("document-open"));
    std::printf("REPORT icon-theme=%s fallback=%s document-open=%s\n", qPrintable(QIcon::themeName()),
                qPrintable(QIcon::fallbackThemeName()), icon.isNull() ? "missing" : "found");
    if (icon.isNull()) {
        ++failures;
    }

    QQuickStyle::setStyle(QStringLiteral("org.kde.desktop"));
    QQmlApplicationEngine engine;
    QObject::connect(&engine, &QQmlApplicationEngine::warnings, [&failures](const QList<QQmlError> &list) {
        for (const QQmlError &error : list) {
            std::printf("FAIL qml %s\n", qPrintable(error.toString()));
            ++failures;
        }
    });
    engine.loadFromModule("org.zganda.hello", "Main");
    if (engine.rootObjects().isEmpty()) {
        std::printf("FAIL the window did not load\n");
        return 2;
    }
    std::printf("REPORT quick-style=%s\n", qPrintable(QQuickStyle::name()));
    auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());

    QTimer::singleShot(2000, &app, [&]() {
        const QString theme = window->property("themeClass").toString();
        std::printf("REPORT kirigami-theme=%s\n", qPrintable(theme));
        if (!theme.contains(QLatin1String("PlasmaDesktopTheme"))) {
            std::printf("FAIL Kirigami did not load the org.kde.desktop platform plugin\n");
            ++failures;
        }
        const QImage image = window->grabWindow();
        const QByteArray path = qgetenv("HELLO_SCREENSHOT");
        if (!path.isEmpty()) {
            image.save(QString::fromLocal8Bit(path));
        }
        std::printf("REPORT screenshot=%dx%d warnings=%d failures=%d\n", image.width(), image.height(),
                    g_warnings, failures);
        std::fflush(stdout);
        QCoreApplication::exit(failures == 0 && !image.isNull() ? 0 : 3);
    });
    return app.exec();
}
