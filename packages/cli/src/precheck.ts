import { checkExportOptions, ConfigError, TrustError } from '@flowctl/core';
import type { Runnable, Values } from './argv.js';
import { checkRunOptions } from './mobile-run.js';
import { checkUploadOptions } from './mobile-upload.js';
import { keyCustody, keyRequest } from './trust-key-opts.js';
import {
  checkDestructiveOptions,
  destructiveOptions,
} from './trust-destructive-add.js';

/** Runs `check`, and turns a `trust_entry_invalid` refusal of an option into a usage error (exit 2). */
const asUsage = (check: () => void): void => {
  try {
    check();
  } catch (e) {
    if (e instanceof TrustError && e.kind === 'trust_entry_invalid')
      throw new ConfigError(e.message);
    throw e;
  }
};

/**
 * Checks of a command's own arguments and options that need no config, no store and no file. Each throws a usage error
 * (exit 2), so a bad option stays a usage error whether or not a terminal is attached; they run before the terminal
 * check.
 */
const CHECKS: Partial<Record<Runnable, (args: string[], v: Values) => void>> = {
  'trust export': (_args, v) => {
    if (v['for-ci'] !== true)
      throw new ConfigError(
        'trust export needs --for-ci <dir>; it is the only export there is.',
      );
    checkExportOptions({ layout: v.layout, expires: v.expires });
  },
  'mobile upload': (_args, v) => checkUploadOptions(v),
  'mobile run': (_args, v) => checkRunOptions(v),
  'trust key new': (_args, v) => asUsage(() => void keyRequest(v)),
  'trust key add': (_args, v) =>
    asUsage(() => {
      keyRequest(v);
      keyCustody(v);
    }),
  'trust add destructive': (args, v) =>
    checkDestructiveOptions(args, destructiveOptions(v)),
};

/** The options only the `mobile` commands know, and which of them each accepts. */
const MOBILE_ONLY = [
  'label',
  'status',
  'timeout',
  'build',
  'upload',
  'artifacts',
  'no-record',
] as const;
const MOBILE_ACCEPTS: Partial<Record<Runnable, readonly string[]>> = {
  'mobile upload': ['label', 'status', 'timeout'],
  'mobile run': MOBILE_ONLY,
};

/**
 * An option of another command is a usage error (exit 2), not silently ignored: the mobile-only options on any other
 * command, and the run-only ones on `mobile upload`.
 *
 * @throws {ConfigError} naming the option.
 */
export function checkForeignOptions(name: Runnable, v: Values): void {
  const accepted = MOBILE_ACCEPTS[name] ?? [];
  for (const option of MOBILE_ONLY) {
    const given = v[option] !== undefined && v[option] !== false;
    if (given && !accepted.includes(option))
      throw new ConfigError(`--${option} is not an option of ${name}`);
  }
}

/** Runs the pure checks of `name`, if it has any; call it before the terminal and the store are touched. */
export function precheck(name: Runnable, args: string[], v: Values): void {
  checkForeignOptions(name, v);
  CHECKS[name]?.(args, v);
}
