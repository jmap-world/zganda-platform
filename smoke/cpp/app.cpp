// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// The checks of the smoke program, each written against the public API a program uses, and the
// application they run in: a QApplication (the desktop style draws with a QStyle), the Breeze
// QStyle and the org.kde.desktop Qt Quick Controls style.
//
// Every plugin is linked statically. Qt's own plugins and QML modules, Kirigami's and the desktop
// style's are imported by the `_init` objects on the probe's link line. KDE's Qt plugins below
// and those of the ZgandaPlatformPlugins package are plain static libraries, so nothing on the
// link line imports them: Q_IMPORT_PLUGIN does.

#include "app.h"
#include "support.h"

#include "smoke_plugins.h"

#include <KIconTheme>
#include <KLocalizedString>
#include <QApplication>
#include <QAudioBuffer>
#include <QAudioDecoder>
#include <QByteArray>
#include <QElapsedTimer>
#include <QFile>
#include <QIcon>
#include <QImage>
#include <QImageReader>
#include <QJsonArray>
#include <QJsonObject>
#include <QMediaPlayer>
#include <QPdfDocument>
#include <QPluginLoader>
#include <QQmlApplicationEngine>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QStyle>
#include <QStyleFactory>
#include <QTimer>
#include <QTranslator>
#include <QUrl>
#include <QVideoFrame>
#include <QVideoSink>
#include <QtPlugin>
#include <QtQml/qtqml-config.h>

#include <QtGui/private/qguiapplication_p.h>
#include <QtQml/private/qqmlmetatype_p.h>
#include <qpa/qplatformtheme.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <typeinfo>

Q_IMPORT_PLUGIN(StylePlugin)           // Breeze's QStyle
Q_IMPORT_PLUGIN(KirigamiPlasmaFactory) // Kirigami's platform plugin, from qqc2-desktop-style
Q_IMPORT_PLUGIN(KIconEnginePlugin)     // KIconThemes' icon engine
#if defined(Q_OS_LINUX)
Q_IMPORT_PLUGIN(KdePlatformThemePlugin) // plasma-integration's platform theme
Q_IMPORT_PLUGIN(KWaylandPlugin)         // KWindowSystem's Wayland back end
#endif

namespace smoke {

rust::String toRust(const QString &text)
{
    const QByteArray utf8 = text.toUtf8();
    return rust::String(utf8.constData(), static_cast<std::size_t>(utf8.size()));
}

QString qstring(rust::Str text)
{
    return QString::fromUtf8(text.data(), static_cast<qsizetype>(text.size()));
}

QString qmlErrors(const QList<QQmlError> &errors)
{
    QStringList lines;
    for (const QQmlError &error : errors) {
        lines.append(error.toString());
    }
    return lines.join(QStringLiteral("; "));
}

namespace {
QStringList g_themeMessages;
} // namespace

QStringList themeMessages()
{
    return g_themeMessages;
}

namespace {

void messageHandler(QtMsgType type, const QMessageLogContext &context, const QString &message)
{
    const char *kind = "info";
    switch (type) {
    case QtDebugMsg: kind = "debug"; break;
    case QtInfoMsg: kind = "info"; break;
    case QtWarningMsg: kind = "warning"; break;
    case QtCriticalMsg: kind = "critical"; break;
    case QtFatalMsg: kind = "fatal"; break;
    }
    if (context.category != nullptr && std::strcmp(context.category, "qt.qpa.theme") == 0) {
        g_themeMessages.append(message);
    }
    std::fprintf(stderr, "[%s] %s\n", kind, message.toLocal8Bit().constData());
    std::fflush(stderr);
}

} // namespace
} // namespace smoke

using smoke::qmlErrors;
using smoke::qstring;
using smoke::toRust;
using smoke::waitFor;

namespace {

QApplication *g_app = nullptr;

// A check's result: the reason it failed, or an empty string when `reason` is empty.
rust::String fail(const QString &reason)
{
    return toRust(reason);
}

#if defined(Q_OS_LINUX)
// The platform theme zganda chooses on Linux unless the user named one. On KDE Plasma Qt picks
// plasma-integration's theme by itself. Elsewhere Qt would fall back to a generic theme that
// follows neither the desktop's colour scheme nor its file dialog, so Qt's portal theme is asked
// for: it reads both from xdg-desktop-portal, and keeps the desktop's own theme, such as Qt's
// GNOME theme, for everything else.
void choosePlatformTheme()
{
    if (!qEnvironmentVariableIsEmpty("QT_QPA_PLATFORMTHEME")) {
        return;
    }
    const QList<QByteArray> desktops = qgetenv("XDG_CURRENT_DESKTOP").toUpper().split(':');
    if (desktops.contains(QByteArrayLiteral("KDE"))) {
        return;
    }
    qputenv("QT_QPA_PLATFORMTHEME", QByteArrayLiteral("xdgdesktopportal"));
}
#endif

// Whether an image has a pixel unlike its first, which a blank page has not.
bool hasContent(const QImage &image)
{
    const QImage argb = image.convertToFormat(QImage::Format_ARGB32);
    const QRgb first = argb.pixel(0, 0);
    for (int y = 0; y < argb.height(); ++y) {
        for (int x = 0; x < argb.width(); ++x) {
            if (argb.pixel(x, y) != first) {
                return true;
            }
        }
    }
    return false;
}

// The first message of a gettext catalogue that has a translation and no context, no plural
// and no placeholder, as its original and its translation. The format is GNU gettext's: a magic
// number, the count, and the offsets of two tables of (length, offset) pairs.
bool firstMessage(const QByteArray &mo, QByteArray *original, QByteArray *translation)
{
    const auto word = [&mo](qsizetype at, bool swap) -> quint32 {
        if (at < 0 || at + 4 > mo.size()) {
            return 0;
        }
        quint32 value = 0;
        std::memcpy(&value, mo.constData() + at, 4);
        return swap ? qbswap(value) : value;
    };
    if (mo.size() < 20) {
        return false;
    }
    const quint32 magic = word(0, false);
    const bool swap = magic == 0xde120495U;
    if (magic != 0x950412deU && !swap) {
        return false;
    }
    const quint32 count = word(8, swap);
    const quint32 originals = word(12, swap);
    const quint32 translations = word(16, swap);
    const auto string = [&](quint32 table, quint32 index) -> QByteArray {
        const quint32 length = word(table + index * 8, swap);
        const quint32 offset = word(table + index * 8 + 4, swap);
        if (qsizetype(offset) + qsizetype(length) > mo.size()) {
            return {};
        }
        return QByteArray(mo.constData() + offset, length);
    };
    for (quint32 i = 0; i < count; ++i) {
        const QByteArray from = string(originals, i);
        const QByteArray to = string(translations, i);
        if (from.isEmpty() || to.isEmpty() || from == to || from.contains('\x04')
            || from.contains('\0') || to.contains('\0') || from.contains('%')) {
            continue;
        }
        *original = from;
        *translation = to;
        return true;
    }
    return false;
}

} // namespace

rust::String smoke_start()
{
    qInstallMessageHandler(smoke::messageHandler);
#if defined(Q_OS_LINUX)
    choosePlatformTheme();
#endif
    static int argc = 1;
    static char name[] = "smoke";
    static char *argv[] = {name, nullptr};

    QQuickWindow::setGraphicsApi(QSGRendererInterface::Software);
    // Registers the Breeze icons compiled into KF6BreezeIcons as the fallback icon theme. In a
    // static build this call is also what links KIconThemes' start-up code into the program.
    KIconTheme::initTheme();
    // Kept for the life of the process, and reachable from here, so no leak check reports it.
    g_app = new QApplication(argc, argv);
    QStyle *breeze = QStyleFactory::create(QStringLiteral("Breeze"));
    if (breeze == nullptr) {
        return fail(QStringLiteral("no Breeze QStyle; the styles: ")
                    + QStyleFactory::keys().join(QLatin1Char(',')));
    }
    QApplication::setStyle(breeze);
    QQuickStyle::setStyle(QStringLiteral("org.kde.desktop"));
    return {};
}

rust::String smoke_window()
{
    QStringList failures;
    if (QApplication::style()->name().compare(QLatin1String("breeze"), Qt::CaseInsensitive) != 0) {
        failures.append(QStringLiteral("the QStyle is %1, not Breeze").arg(QApplication::style()->name()));
    }
#if defined(Q_OS_LINUX)
    QPlatformTheme *theme = QGuiApplicationPrivate::platformTheme();
    if (theme == nullptr || std::strstr(typeid(*theme).name(), "KdePlatformTheme") == nullptr) {
        failures.append(QStringLiteral("plasma-integration's platform theme is not in use"));
    }
#endif
    if (QIcon::fromTheme(QStringLiteral("document-open")).isNull()) {
        failures.append(QStringLiteral("the icon theme has no document-open; theme %1, fallback %2")
                            .arg(QIcon::themeName(), QIcon::fallbackThemeName()));
    }

    QQmlApplicationEngine engine;
    QList<QQmlError> warnings;
    QObject::connect(&engine, &QQmlApplicationEngine::warnings,
                     [&warnings](const QList<QQmlError> &list) { warnings.append(list); });
    engine.loadFromModule("org.zganda.smoke", "Main");
    if (engine.rootObjects().isEmpty()) {
        return fail(QStringLiteral("the window did not load: ") + qmlErrors(warnings));
    }
    auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());
    if (window == nullptr) {
        return fail(QStringLiteral("the root object is not a window"));
    }
    bool framed = false;
    QObject::connect(window, &QQuickWindow::frameSwapped, window, [&framed]() { framed = true; });
    if (!waitFor([&]() { return window->isExposed() && framed; })) {
        return fail(QStringLiteral("the window did not map and draw a frame"));
    }
    if (QQuickStyle::name() != QLatin1String("org.kde.desktop")) {
        failures.append(QStringLiteral("the Quick style is %1, not org.kde.desktop").arg(QQuickStyle::name()));
    }
    const QString themeClass = window->property("themeClass").toString();
    if (!themeClass.contains(QLatin1String("PlasmaDesktopTheme"))) {
        failures.append(QStringLiteral("Kirigami.Theme is %1, not a PlasmaDesktopTheme").arg(themeClass));
    }
    auto *card = window->findChild<QQuickItem *>(QStringLiteral("formCard"));
    if (card == nullptr || !card->isVisible() || card->height() <= 0) {
        failures.append(QStringLiteral("the FormCard is not shown"));
    }
    if (window->grabWindow().isNull()) {
        failures.append(QStringLiteral("the window cannot be grabbed"));
    }
    if (!warnings.isEmpty()) {
        failures.append(QStringLiteral("QML warnings: ") + qmlErrors(warnings));
    }
    return fail(failures.join(QStringLiteral("; ")));
}

rust::String smoke_import(rust::Str uri)
{
    static QQmlEngine *engine = new QQmlEngine;
    const QString module = qstring(uri);
    QQmlComponent component(engine);
    component.setData(QStringLiteral("import %1\nimport QtQml\nQtObject {}\n").arg(module).toUtf8(),
                      QUrl(QStringLiteral("smoke:/imports.qml")));
    if (component.isError()) {
        return fail(module + QStringLiteral(": ") + qmlErrors(component.errors()));
    }
    return {};
}

rust::String smoke_image(rust::Str path, std::int32_t width, std::int32_t height)
{
    QImageReader reader(qstring(path));
    reader.setAutoTransform(false);
    const QImage image = reader.read();
    if (image.isNull()) {
        return fail(QStringLiteral("does not decode: %1").arg(reader.errorString()));
    }
    if (image.width() != width || image.height() != height) {
        return fail(QStringLiteral("decodes to %1x%2, not %3x%4")
                        .arg(image.width()).arg(image.height()).arg(width).arg(height));
    }
    return {};
}

rust::String smoke_pdf(rust::Str path)
{
    QPdfDocument document;
    const QPdfDocument::Error error = document.load(qstring(path));
    if (error != QPdfDocument::Error::None) {
        return fail(QStringLiteral("does not load: error %1").arg(static_cast<int>(error)));
    }
    if (document.pageCount() < 1) {
        return fail(QStringLiteral("has no page"));
    }
    const QImage page = document.render(0, QSize(200, 260));
    if (page.isNull()) {
        return fail(QStringLiteral("page 1 does not render"));
    }
    if (!hasContent(page)) {
        return fail(QStringLiteral("page 1 renders blank"));
    }
    return {};
}

rust::String smoke_video(rust::Str path, std::int32_t width, std::int32_t height)
{
    QMediaPlayer player;
    QVideoSink sink;
    player.setVideoSink(&sink);
    QSize size;
    QString error;
    QObject::connect(&sink, &QVideoSink::videoFrameChanged, &sink, [&size](const QVideoFrame &frame) {
        if (frame.isValid() && size.isEmpty()) {
            size = frame.size();
        }
    });
    QObject::connect(&player, &QMediaPlayer::errorOccurred, &player,
                     [&error](QMediaPlayer::Error, const QString &text) { error = text; });
    player.setSource(QUrl::fromLocalFile(qstring(path)));
    player.play();
    const bool done = waitFor([&]() { return !size.isEmpty() || !error.isEmpty(); });
    player.stop();
    if (!error.isEmpty()) {
        return fail(QStringLiteral("does not play: ") + error);
    }
    if (!done) {
        return fail(QStringLiteral("no frame decoded"));
    }
    if (size != QSize(width, height)) {
        return fail(QStringLiteral("decodes frames of %1x%2, not %3x%4")
                        .arg(size.width()).arg(size.height()).arg(width).arg(height));
    }
    return {};
}

rust::String smoke_audio(rust::Str path)
{
    QAudioDecoder decoder;
    qint64 frames = 0;
    QString error;
    bool finished = false;
    QObject::connect(&decoder, &QAudioDecoder::bufferReady, &decoder, [&]() {
        const QAudioBuffer buffer = decoder.read();
        if (buffer.isValid()) {
            frames += buffer.frameCount();
        }
    });
    QObject::connect(&decoder, qOverload<QAudioDecoder::Error>(&QAudioDecoder::error), &decoder,
                     [&](QAudioDecoder::Error) { error = decoder.errorString(); });
    QObject::connect(&decoder, &QAudioDecoder::finished, &decoder, [&finished]() { finished = true; });
    decoder.setSource(QUrl::fromLocalFile(qstring(path)));
    decoder.start();
    const bool done = waitFor([&]() { return frames > 0 || !error.isEmpty() || finished; });
    decoder.stop();
    if (!error.isEmpty()) {
        return fail(QStringLiteral("does not decode: ") + error);
    }
    if (!done || frames == 0) {
        return fail(QStringLiteral("no audio buffer decoded"));
    }
    return {};
}

rust::String smoke_qml_network()
{
#if QT_CONFIG(qml_network)
    return fail(QStringLiteral("Qt QML is built with network access (qml_network)"));
#else
    // Without qml_network the engine has no network access manager factory to set: the API is
    // not compiled. A remote image must then fail to load.
    QQmlEngine engine;
    QQmlComponent component(&engine);
    component.setData("import QtQuick\nImage { source: \"http://127.0.0.1:9/x.png\" }\n",
                      QUrl(QStringLiteral("smoke:/network.qml")));
    std::unique_ptr<QObject> image(component.create());
    if (!image) {
        return fail(QStringLiteral("the image does not load: ") + qmlErrors(component.errors()));
    }
    // Image.Status: Null 0, Ready 1, Loading 2, Error 3.
    const auto status = [&image]() { return image->property("status").toInt(); };
    if (!waitFor([&]() { return status() != 2; })) {
        return fail(QStringLiteral("the remote image is still loading"));
    }
    if (status() != 3) {
        return fail(QStringLiteral("the remote image ends in status %1, not Image.Error").arg(status()));
    }
    return {};
#endif
}

rust::String smoke_translations(rust::Str prefix)
{
    const QString root = qstring(prefix);
    QStringList failures;

    // Kirigami Addons' catalogue, through KI18n and the base layer's libintl.
    const QByteArray domain = "kirigami-addons6";
    const QString locale = root + QStringLiteral("/share/locale");
    QFile file(locale + QStringLiteral("/de/LC_MESSAGES/") + QString::fromLatin1(domain) + QStringLiteral(".mo"));
    QByteArray original;
    QByteArray translation;
    if (!file.open(QIODevice::ReadOnly)) {
        failures.append(QStringLiteral("cannot read %1").arg(file.fileName()));
    } else if (!firstMessage(file.readAll(), &original, &translation)) {
        failures.append(QStringLiteral("%1 holds no plain message").arg(file.fileName()));
    } else {
        KLocalizedString::addDomainLocaleDir(domain, locale);
        const QString got = ki18nd(domain.constData(), original.constData()).toString(QStringList{QStringLiteral("de")});
        if (got != QString::fromUtf8(translation)) {
            failures.append(QStringLiteral("KI18n translates \"%1\" to \"%2\", not \"%3\"")
                                .arg(QString::fromUtf8(original), got, QString::fromUtf8(translation)));
        }
    }

    // Qt's own catalogue.
    QTranslator qt;
    if (!qt.load(QStringLiteral("qtbase_de"), root + QStringLiteral("/translations")) || qt.isEmpty()) {
        failures.append(QStringLiteral("qtbase_de does not load from %1/translations").arg(root));
    }
    return fail(failures.join(QStringLiteral("; ")));
}

rust::String smoke_qml_aot()
{
    QQmlEngine engine;
    QQmlComponent component(&engine);
    component.loadFromModule("org.zganda.smoke.compiled", "Compiled");
    std::unique_ptr<QObject> object(component.create());
    if (!object) {
        return fail(QStringLiteral("Compiled.qml does not load: ") + qmlErrors(component.errors()));
    }
    const int answer = object->property("answer").toInt();
    if (answer != 42) {
        return fail(QStringLiteral("the binding evaluates to %1, not 42").arg(answer));
    }
    QUrl url = component.url();
    if (url.isEmpty()) {
        url = QUrl(QStringLiteral("qrc:/qt/qml/org/zganda/smoke/compiled/Compiled.qml"));
    }
    QQmlMetaType::CachedUnitLookupError status = QQmlMetaType::CachedUnitLookupError::NoError;
    const QQmlPrivate::CachedQmlUnit *unit =
        QQmlMetaType::findCachedCompilationUnit(url, QQmlMetaType::AcceptUntyped, &status);
    if (unit == nullptr) {
        return fail(QStringLiteral("%1 was not compiled ahead of time (lookup error %2)")
                        .arg(url.toString()).arg(static_cast<int>(status)));
    }
    if (unit->aotCompiledFunctions == nullptr || unit->aotCompiledFunctions[0].functionPtr == nullptr) {
        return fail(QStringLiteral("%1 has no function compiled to C++").arg(url.toString()));
    }
    return {};
}

rust::Vec<rust::String> smoke_static_plugins()
{
    rust::Vec<rust::String> out;
    for (const QStaticPlugin &plugin : QPluginLoader::staticPlugins()) {
        const QJsonObject meta = plugin.metaData();
        QStringList keys;
        for (const QJsonValue &key : meta.value(QStringLiteral("MetaData")).toObject().value(QStringLiteral("Keys")).toArray()) {
            keys.append(key.toString().toLower());
        }
        const bool instance = plugin.instance() != nullptr;
        const QString entry = meta.value(QStringLiteral("className")).toString() + QLatin1Char('\t')
            + keys.join(QLatin1Char(',')) + QLatin1Char('\t') + (instance ? QLatin1Char('1') : QLatin1Char('0'));
        out.push_back(toRust(entry));
    }
    return out;
}

void smoke_finish()
{
    std::fflush(stdout);
}
