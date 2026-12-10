/* SPDX-License-Identifier: GPL-3.0-only */
/* SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee> */

/*
 * The program the binary checks are tested on. The local buffer gives `main` a stack protector,
 * and the copy into it with a size known only at run time, like the call to `printf`, is a call
 * that _FORTIFY_SOURCE replaces with its checked form.
 */

#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  char name[16];
  size_t length = strlen(argv[0]);
  if (length >= sizeof name) {
    length = sizeof name - 1;
  }
  memcpy(name, argv[0], length);
  name[length] = '\0';
  printf("hello from %s, with %d arguments\n", name, argc - 1);
  return 0;
}
