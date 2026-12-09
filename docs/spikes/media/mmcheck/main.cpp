// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Decodes a short WAV file written here through the linked media backend, and reports what the
// backend lists as decodable. Exits non-zero unless the decode delivers audio.

#include <QAudioDecoder>
#include <QGuiApplication>
#include <QMediaFormat>
#include <QTemporaryFile>
#include <QTimer>
#include <QUrl>
#include <QtEndian>
#include <cmath>
#include <cstdio>

static QByteArray wav()
{
    const int rate = 8000, samples = 800;
    QByteArray pcm(samples * 2, Qt::Uninitialized);
    for (int i = 0; i < samples; ++i)
        qToLittleEndian<qint16>(qint16(8000 * std::sin(i * 0.3)), pcm.data() + 2 * i);
    QByteArray h(44, Qt::Uninitialized);
    char *p = h.data();
    memcpy(p, "RIFF", 4); qToLittleEndian<quint32>(36 + pcm.size(), p + 4);
    memcpy(p + 8, "WAVEfmt ", 8); qToLittleEndian<quint32>(16, p + 16);
    qToLittleEndian<quint16>(1, p + 20); qToLittleEndian<quint16>(1, p + 22);
    qToLittleEndian<quint32>(rate, p + 24); qToLittleEndian<quint32>(rate * 2, p + 28);
    qToLittleEndian<quint16>(2, p + 32); qToLittleEndian<quint16>(16, p + 34);
    memcpy(p + 36, "data", 4); qToLittleEndian<quint32>(pcm.size(), p + 40);
    return h + pcm;
}

int main(int argc, char **argv)
{
    QGuiApplication app(argc, argv);
    QMediaFormat format;
    std::printf("QMediaFormat decode lists: %lld file formats, %lld audio codecs, %lld video codecs\n",
                qlonglong(format.supportedFileFormats(QMediaFormat::Decode).size()),
                qlonglong(format.supportedAudioCodecs(QMediaFormat::Decode).size()),
                qlonglong(format.supportedVideoCodecs(QMediaFormat::Decode).size()));

    QTemporaryFile file(QStringLiteral("XXXXXX.wav"));
    if (!file.open())
        return 2;
    file.write(wav());
    file.close();

    QAudioDecoder decoder;
    qint64 frames = 0;
    QObject::connect(&decoder, &QAudioDecoder::bufferReady, [&] {
        frames += decoder.read().frameCount();
    });
    QObject::connect(&decoder, &QAudioDecoder::finished, &app, &QCoreApplication::quit);
    QObject::connect(&decoder, qOverload<QAudioDecoder::Error>(&QAudioDecoder::error), [&] {
        std::printf("decoder error: %s\n", qPrintable(decoder.errorString()));
        app.quit();
    });
    QTimer::singleShot(20000, &app, &QCoreApplication::quit);
    decoder.setSource(QUrl::fromLocalFile(file.fileName()));
    decoder.start();
    app.exec();
    std::printf("decoded %lld audio frames from an 800-frame WAV\n", qlonglong(frames));
    return frames > 0 ? 0 : 1;
}
