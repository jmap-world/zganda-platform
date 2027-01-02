// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#pragma once

#include "rust/cxx.h"

#include <cstdint>

// The checks of the smoke program. Each returns an empty string when it passes, and the reason
// when it fails.
rust::String smoke_start();
rust::String smoke_window();
rust::String smoke_import(rust::Str uri);
rust::String smoke_type(rust::Str uri, rust::Str name);
rust::String smoke_image(rust::Str path, std::int32_t width, std::int32_t height);
rust::String smoke_pdf(rust::Str path);
rust::String smoke_video(rust::Str path, std::int32_t width, std::int32_t height);
rust::String smoke_audio(rust::Str path);
rust::String smoke_qml_network();
rust::String smoke_translations(rust::Str prefix);
rust::String smoke_qml_aot();
rust::Vec<rust::String> smoke_static_plugins();
void smoke_finish();
