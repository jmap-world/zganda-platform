// SPDX-License-Identifier: GPL-3.0-only
// SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

import { RefusalError } from "./refusal-error";

/**
 * A command that started and exited with an error. Unlike a command that cannot start, it may
 * succeed when run again, if what failed was the network.
 */
export class CommandFailedError extends RefusalError {
  public override name = "CommandFailedError";
}
