/* SPDX-License-Identifier: GPL-3.0-only */
/* SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee> */

/*
 * An arm64 Linux program linked without the C library or its start files, whose only input is
 * this file. Compiled with branch protection, it carries BTI and PAC in its GNU property note,
 * which the checks' reading of that note is tested on.
 */

void _start(void) {
  /* exit(0): the syscall number in x8, the status in x0. */
  __asm__ volatile("mov x0, #0\n\tmov x8, #93\n\tsvc #0");
  for (;;) {
  }
}
