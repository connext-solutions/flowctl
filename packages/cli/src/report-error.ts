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

/** The longest part of an option the CLI echoes in a parse error. */
const MAX_OPTION_SHOWN = 16;

/**
 * The message of an argument parse error, safe to print: every long option-like argument (a mistyped
 * `--$TAPFLOW_TOKEN` expands to the secret) is cut to a short prefix wherever the message repeats it, and the text goes
 * through {@link terminalSafeLines} and is bounded.
 */
export function parseErrorText(message: string, argv: string[]): string {
  let text = message;
  const names = argv
    .filter((a) => a.startsWith('-'))
    .flatMap((a) => (a.includes('=') ? [a, a.slice(0, a.indexOf('='))] : [a]))
    .filter((a) => a.length > MAX_OPTION_SHOWN)
    .sort((a, b) => b.length - a.length);
  for (const a of names)
    text = text.replaceAll(a, `${a.slice(0, MAX_OPTION_SHOWN)}…`);
  const safe = terminalSafeLines(text);
  return safe.length > 300 ? `${safe.slice(0, 300)}…` : safe;
}

/**
 * Prints an error to stderr and returns its exit code: 2 or 3 for the errors flowctl raises on purpose, and 2
 * (infrastructure) with `internal error:` and a bounded description for anything else.
 */
export function reportError(e: unknown): number {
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
  process.stderr.write(`flowctl: internal error: ${describeUnknown(e)}\n`);
  return 2;
}

/** The longest message an internal error prints. */
const MAX_INTERNAL = 300;

/**
 * A short, escaped description of any thrown value for an internal error: `Name: message` for an `Error`, the text of
 * a string, otherwise only its type; never a stack and never more than 300 characters.
 */
export function describeUnknown(e: unknown): string {
  const raw =
    e instanceof Error
      ? `${e.name}: ${e.message}`
      : typeof e === 'string'
        ? e
        : `a thrown ${typeof e} value`;
  const text = terminalSafeLines(raw).replaceAll('\n', ' ');
  return text.length > MAX_INTERNAL ? `${text.slice(0, MAX_INTERNAL)}…` : text;
}
