import { ConfigError, TrustError } from '@flowctl/core';
import type { Runnable, Values } from './argv.js';
import { keyCustody, keyRequest } from './trust-key-opts.js';

const DESTRUCTIVE_NEEDS =
  'trust add destructive needs <flow> --env <env> --from-run <run id>, or --renew <id>... or --renew-env <env>';

/**
 * Checks of a command's own arguments and options that need no config and no store. Each throws the same error the
 * command would, so a usage error stays a usage error (exit 2) and is reported before the terminal check.
 */
const CHECKS: Partial<Record<Runnable, (args: string[], v: Values) => void>> = {
  'trust export': (_args, v) => {
    if (v['for-ci'] !== true)
      throw new TrustError(
        'trust_entry_invalid',
        'trust export needs --for-ci <dir>; it is the only export there is.',
      );
  },
  'trust key new': (_args, v) => {
    keyRequest(v);
  },
  'trust key add': (_args, v) => {
    keyRequest(v);
    keyCustody(v);
  },
  'trust add destructive': (args, v) => {
    if (v.renew || v['renew-env'] !== undefined) {
      if (
        v.renew === (v['renew-env'] !== undefined) ||
        (v.renew && args.length === 0) ||
        (!v.renew && args.length > 0)
      )
        throw new ConfigError(
          'trust add destructive takes --renew <id>... or --renew-env <env>, not both',
        );
      return;
    }
    if (args.length !== 1 || v.env === undefined || v['from-run'] === undefined)
      throw new ConfigError(DESTRUCTIVE_NEEDS);
  },
};

/** Runs the pure checks of `name`, if it has any; call it before the terminal and the store are touched. */
export function precheck(name: Runnable, args: string[], v: Values): void {
  CHECKS[name]?.(args, v);
}
