import {
  ConfigError,
  FlowError,
  RunError,
  TrustError,
  USAGE_KINDS,
} from '@flowctl/core';
import { terminalSafe } from './summary.js';

/**
 * `text` safe to print with its line breaks kept: each line goes through {@link terminalSafe}, so a control or hidden
 * character in a message is written as `\u{XXXX}` while a multi-line message stays readable.
 */
export const terminalSafeLines = (text: string): string =>
  text
    .split('\n')
    .map((line) => terminalSafe(line, Infinity))
    .join('\n');

/**
 * Prints a known flowctl error to stderr and returns its exit code; `undefined` for any other error, which the caller
 * rethrows.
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
  return undefined;
}
