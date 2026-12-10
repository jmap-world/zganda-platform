// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { expect, test } from "bun:test";
import { RefusalError } from "../src/lib";
import { refuseExported } from "../src/checks/exported";

const OPENSSL = ["SSL_free", "SSL_new", "OPENSSL_init_crypto"];

const planted = (): void => {
  refuseExported(["SSL_new", "main"], OPENSSL, "libcups and its static OpenSSL");
};

test("a program that exports a symbol of the archives is refused, naming the symbol", () => {
  expect(planted).toThrow(RefusalError);
  expect(planted).toThrow("SSL_new");
  expect(planted).toThrow("--exclude-libs");
});

test("a program that exports none of the archives' symbols passes", () => {
  expect(() => {
    refuseExported(["main", "_IO_stdin_used"], OPENSSL, "libcups and its static OpenSSL");
  }).not.toThrow();
});
