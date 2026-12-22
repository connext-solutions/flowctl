import {
  ConfigError,
  FlowError,
  RunError,
  TrustError,
  USAGE_KINDS,
} from '@flowctl/core';
import { terminalSafe } from './summary.js';

/**
 * `text` safe to print with its line breaks kept: each line goes through strict {@link terminalSafe}, so a control or
 * hidden character is written as `\u{XXXX}`, and every line after the first is indented by two spaces, so text from a
 * repo can never start a line with `flowctl:` and pass for a message of its own.
 */
export const terminalSafeLines = (text: string): string =>
  text
    .split('\n')
    .map(
      (line, i) =>
        `${i === 0 ? '' : '  '}${terminalSafe(line, Infinity, true)}`,
    )
    .join('\n');

/**
 * Prints an error to stderr and returns its exit code: 2 or 3 for the errors flowctl raises on purpose, 1 with
 * `internal error:` for any other `Error` (never a raw stack or an unescaped message); `undefined` only for a thrown
 * value that is not an `Error`, which the caller rethrows.
 */
export function reportError(e: unknown): number | undefined {
  if (e instanceof TrustError) {
    process.stderr.write(
      `flowctl: ${e.kind}: ${terminalSafeLines(e.message)}\n`,
    );
    return USAGE_KINDS.includes(e.kind) ? 2 : 3;
  }
  if (e instanceof RunError) {
    process.stderr.write(
      `flowctl: ${e.kind}: ${terminalSafeLines(e.message)}\n`,
    );
    return 2;
  }
  if (e instanceof ConfigError || e instanceof FlowError) {
    process.stderr.write(`flowctl: ${terminalSafeLines(e.message)}\n`);
    return 2;
  }
  if (e instanceof Error) {
    process.stderr.write(
      `flowctl: internal error: ${terminalSafeLines(e.message)}\n`,
    );
    return 1;
  }
  return undefined;
}
