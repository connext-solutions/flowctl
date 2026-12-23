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

/** The longest typed option name that is compared with the known options for a suggestion. */
const MAX_SUGGEST = 40;

/** The edit distance between `a` and `b` (insert, delete, replace), computed row by row. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          (row[j] ?? 0) + 1,
          (next[j - 1] ?? 0) + 1,
          (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[b.length] ?? 0;
}

/**
 * Where an unknown option sits in `argv` and what it may have meant, without echoing it: `Unknown option at argument
 * N` (N counts from 1) and, when the typed name is at most 40 characters and within two edits of a known option,
 * `Did you mean --<known>?` with the known name. The typed text is never printed.
 */
function unknownOption(
  message: string,
  argv: readonly string[],
  known: readonly string[],
): string {
  const typed =
    argv
      .map((a) => (a.includes('=') ? a.slice(0, a.indexOf('=')) : a))
      .find((a) => message.startsWith(`Unknown option '${a}'`)) ?? '';
  const at =
    typed === ''
      ? -1
      : argv.findIndex((a) => a === typed || a.startsWith(`${typed}=`));
  const where = at < 0 ? '' : ` at argument ${at + 1}`;
  const name = typed.replace(/^-+/, '');
  const best =
    name.length === 0 || name.length > MAX_SUGGEST
      ? undefined
      : known
          .map((k) => ({ k, d: distance(name, k) }))
          .filter((c) => c.d <= 2)
          .sort((x, y) => x.d - y.d)[0];
  return `Unknown option${where}${best === undefined ? '' : `. Did you mean --${best.k}?`}`;
}

/**
 * The message of an argument parse error, safe to print. The text of an unknown option is never echoed (a mistyped
 * `--$TAPFLOW_TOKEN` expands to the secret): the message gives its position and, when close, the known option it may
 * mean. In any other message a quoted name stays only when it is a known option (`'--build <value>'`); every other
 * quoted text becomes `(hidden)`. The replacement is a function, so `$&` and similar patterns in an argument are
 * never expanded. The result is escaped with {@link terminalSafeLines} and bounded.
 */
export function parseErrorText(
  message: string,
  known: readonly string[],
  argv: readonly string[] = [],
): string {
  if (message.startsWith('Unknown option'))
    return unknownOption(message, argv, known);
  const options = new Set(known.map((k) => `--${k}`));
  const text = message.replace(/'([^']*)'/g, (whole, inner: string) => {
    const names = inner.replace(/ <value>$/, '').split(', ');
    return names.every((n) => options.has(n)) ? whole : "'(hidden)'";
  });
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
