// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

// A C++ function that reads one element past a heap array when its input starts with "OOB!".
// It stands for C++ code built into an instrumented static archive and called from Rust.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace {

int read_past_end(const std::string &input) {
  std::vector<int> values(4, static_cast<int>(input.size()));
  const int *data = values.data();
  // values.size() is 4; index 4 is one past the end, and operator[] is not used so that only
  // AddressSanitizer, not the C++ library's own bounds check, can catch the read.
  volatile std::size_t index = values.size();
  return data[index];
}

}  // namespace

extern "C" int zganda_spike_oob(const std::uint8_t *bytes, std::size_t len) {
  std::string input(reinterpret_cast<const char *>(bytes), len);
  if (input.rfind("OOB!", 0) == 0) {
    return read_past_end(input);
  }
  return static_cast<int>(input.size());
}
