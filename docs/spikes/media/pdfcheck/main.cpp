// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// Opens a one-page PDF written here, renders its page and reports what it got. Exits non-zero
// unless the page loads and renders.

#include <QGuiApplication>
#include <QImage>
#include <QPdfDocument>
#include <QTemporaryFile>
#include <cstdio>

static const char kPdf[] =
    "%PDF-1.4\n"
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >> endobj\n"
    "4 0 obj << /Length 35 >> stream\n"
    "1 0 0 rg 20 20 160 160 re f\n"
    "endstream endobj\n"
    "trailer << /Root 1 0 R >>\n"
    "%%EOF\n";

int main(int argc, char **argv)
{
    QGuiApplication app(argc, argv);
    QTemporaryFile file;
    if (!file.open())
        return 2;
    file.write(kPdf, sizeof(kPdf) - 1);
    file.close();

    QPdfDocument doc;
    const auto err = doc.load(file.fileName());
    const QImage img = doc.render(0, QSize(100, 100));
    const QRgb centre = img.isNull() ? 0 : img.pixel(50, 50);
    std::printf("load=%d pages=%d image=%dx%d centre=#%08x\n", int(err), doc.pageCount(),
                img.width(), img.height(), unsigned(centre));
    return (err == QPdfDocument::Error::None && doc.pageCount() == 1 && !img.isNull()) ? 0 : 1;
}
