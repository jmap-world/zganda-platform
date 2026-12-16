// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

#pragma once

#include "rust/cxx.h"

// The Linux desktop checks of the smoke program, which run under a Wayland compositor with a
// mock xdg-desktop-portal on the session bus. A check that fails returns the reason; one that
// passes returns an empty string. A check that reads something returns two strings: what it
// read, then the reason it failed, empty when it passed. On other systems each check fails.
rust::String smoke_desktop_map();
rust::String smoke_desktop_dark();
rust::String smoke_desktop_file_dialog();
rust::String smoke_desktop_fonts();
rust::Vec<rust::String> smoke_desktop_theme();
rust::Vec<rust::String> smoke_desktop_decoration();
rust::Vec<rust::String> smoke_desktop_activation();
