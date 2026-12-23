import {
  type CommandName,
  COMMANDS,
  ConfigError,
  isCommand,
  type McpCommand,
  type TraceMode,
  TRUST_SUBCOMMANDS,
} from '@flowctl/core';
import type { parseArgs } from 'node:util';
import { USAGE } from './usage.js';

/** The options every command accepts; each command reads only its own. */
export const OPTIONS = {
  tag: { type: 'string' },
  env: { type: 'string' },
  repeat: { type: 'string', default: '1' },
  json: { type: 'boolean', default: false },
  headed: { type: 'boolean', default: false },
  heal: { type: 'boolean', default: false },
  'accept-heals': { type: 'boolean', default: false },
  trace: { type: 'string' },
  video: { type: 'boolean', default: false },
  'trust-hooks': { type: 'boolean', default: false },
  'hook-env': { type: 'string', multiple: true },
  pin: { type: 'string', multiple: true },
  'anchor-dir': { type: 'string' },
  replace: { type: 'boolean', default: false },
  'from-run': { type: 'string' },
  renew: { type: 'boolean', default: false },
  'renew-env': { type: 'string' },
  days: { type: 'string' },
  config: { type: 'string' },
  profile: { type: 'string' },
  start: { type: 'string' },
  out: { type: 'string' },
  'require-complete': { type: 'boolean', default: false },
  report: { type: 'string' },
  'report-file': { type: 'string' },
  person: { type: 'string' },
  scope: { type: 'string' },
  expires: { type: 'string' },
  custody: { type: 'string' },
  reason: { type: 'string' },
  gaps: { type: 'boolean', default: false },
  code: { type: 'string' },
  appmap: { type: 'string' },
  spec: { type: 'string' },
  'base-url': { type: 'string' },
  dir: { type: 'string' },
  'for-ci': { type: 'boolean', default: false },
  layout: { type: 'string' },
  'runner-root': { type: 'string', multiple: true },
  'owner-fingerprint': { type: 'string' },
  'expect-layout': { type: 'string' },
  'min-seq': { type: 'string' },
  install: { type: 'boolean', default: false },
  'ci-pin': { type: 'string' },
  label: { type: 'string' },
  status: { type: 'string' },
  timeout: { type: 'string' },
  build: { type: 'string' },
  upload: { type: 'boolean', default: false },
  artifacts: { type: 'boolean', default: false },
  'no-record': { type: 'boolean', default: false },
} as const;

/** The parsed values of {@link OPTIONS}. */
export type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS }>
>['values'];

/** Trust subcommands whose next word names the command too: `trust add env`, `trust key rotate-owner`. */
const GROUPS = new Set(['add', 'key', 'revoke']);

/** The registered command named by the positionals, and its own arguments. */
export function resolve(positionals: string[]): {
  name: string;
  args: string[];
} {
  const [command = '', sub, ...rest] = positionals;
  if (command === 'mobile' && sub !== undefined)
    return { name: `mobile ${sub}`, args: rest };
  if (command !== 'trust')
    return {
      name: command,
      args: sub === undefined ? [] : [sub, ...rest],
    };
  if (sub !== undefined && GROUPS.has(sub)) {
    const [kind = '', ...args] = rest;
    return { name: `trust ${sub} ${kind}`, args };
  }
  return { name: `trust ${sub ?? ''}`, args: rest };
}

/**
 * Prints why `positionals` is not a command and returns exit code 2. A reserved trust subcommand that is not built
 * yet says so; any other word after `trust` may be a flow name from the removed `trust <name>` form, so it names
 * `trust hook`.
 */
export function usageError(name: string, positionals: string[]): number {
  const [command, sub, kind] = positionals;
  let text = USAGE;
  if (command === 'trust' && sub !== undefined && !isCommand(name)) {
    if (GROUPS.has(sub)) {
      if (kind !== undefined)
        text = `flowctl: "trust ${sub} ${knownWord(kind)}" is not available yet.\n${USAGE}`;
    } else if (TRUST_SUBCOMMANDS.includes(sub))
      text = `flowctl: "trust ${sub}" is not available yet.\n${USAGE}`;
    else
      text = `flowctl: Unknown trust command (name hidden); to consent to a flow's hooks run: flowctl trust hook <flow-name>\n${USAGE}`;
  }
  process.stderr.write(`${text}\n`);
  return 2;
}

/** The words of every registered command (`trust`, `add`, `env`, ...); a typed word is echoed only when it is one. */
const COMMAND_WORDS = new Set(
  Object.keys(COMMANDS).flatMap((c) => c.split(' ')),
);

/** `word` when it is a word of a registered command, else a fixed text: user input is never echoed. */
const knownWord = (word: string): string =>
  COMMAND_WORDS.has(word) ? word : '(name hidden)';

/** A registered command the CLI runs: every command but `--help` and the MCP tools. */
export type Runnable = Exclude<CommandName, '--help' | McpCommand>;

/** Accepted argument counts per command, checked before the guard so a typo is a usage error. */
export const ARITY: Record<Runnable, (n: number) => boolean> = {
  init: (n) => n === 0,
  replay: () => true,
  login: (n) => n === 1,
  cleanup: (n) => n === 1,
  observe: (n) => n === 0,
  reconcile: (n) => n <= 1,
  'mobile upload': (n) => n === 0,
  'mobile run': (n) => n === 0,
  'trust init': (n) => n === 0,
  'trust verify-bundle': (n) => n === 1,
  'trust export': (n) => n === 1,
  'trust hook': (n) => n > 0,
  'trust add env': (n) => n === 1,
  'trust add profile': (n) => n === 3,
  'trust add project': (n) => n <= 1,
  'trust add default-env': (n) => n === 1,
  'trust add language': (n) => n === 1,
  'trust add locale': (n) => n === 1,
  'trust add production-origin': (n) => n === 1,
  'trust key rotate-owner': (n) => n === 0,
  'trust key new': (n) => n === 0,
  'trust key add': (n) => n === 1,
  'trust key revoke': (n) => n === 1,
  'trust add system1': (n) => n >= 3,
  'trust add origin': (n) => n === 3,
  'trust add tapflow': (n) => n === 3,
  'trust add destructive': () => true,
  'trust revoke destructive': (n) => n === 1,
  'trust revoke tapflow': (n) => n === 2,
};

/** True when `name` is a registered command the CLI runs (not `--help`, not an MCP tool). */
export const isRunnable = (name: string): name is Runnable =>
  Object.hasOwn(ARITY, name);

/**
 * Whether `--video` asks for a demo video (ADR 0032). A video shows everything the pages showed and cannot be
 * masked, so the CLI says so on stderr.
 */
export function videoMode(value: boolean | undefined): boolean {
  if (value === true)
    process.stderr.write(
      'flowctl: --video records everything the pages show in video-*.webm, slowed down so each step can be read; review a video before you share it.\n',
    );
  return value === true;
}

/**
 * The trace mode `--trace` names (ADR 0030): `safe` (the default when left out) or `full`. A full trace holds
 * cookies, request bodies and page content, so the CLI says so on stderr.
 *
 * @throws {ConfigError} for any other value.
 */
export function traceMode(value: string | undefined): TraceMode | undefined {
  if (value === undefined || value === 'safe') return value;
  if (value !== 'full') throw new ConfigError('--trace must be safe or full');
  process.stderr.write(
    'flowctl: --trace full records cookies, request bodies and page content in trace-*.zip; do not attach those traces to a bug or share them.\n',
  );
  return value;
}
