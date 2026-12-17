// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

/** A refusal the user can act on. The message names the fix. */
export class RefusalError extends Error {
  public override name = "RefusalError";

  public constructor(message: string, options?: Readonly<{ cause?: unknown }>) {
    super(message, options);
  }
}
