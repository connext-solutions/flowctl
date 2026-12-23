import { parseArgs } from 'node:util';
import {
  COMMANDS,
  defaultStoreDir,
  effectiveConfig,
  loadConfig,
  requireStore,
  requireTrust,
  type Trusted,
  type TrustStore,
} from '@flowctl/core';
import { ARITY, isRunnable, OPTIONS, resolve, usageError } from './argv.js';
import type { CliDeps } from './deps.js';
import { HANDLERS, NO_CONFIG, write } from './handlers.js';
import { initCmd } from './init-cmd.js';
import { MID_ROTATION, openFor } from './open-store.js';
import { checkForeignOptions, precheck } from './precheck.js';
import {
  parseErrorText,
  reportError,
  terminalSafeLines,
} from './report-error.js';
import { trustVerifyBundle } from './trust-ci.js';
import { revokeTapflowNoConfig } from './trust-tapflow.js';
import { assertTty } from './trust-tty.js';
import { USAGE } from './usage.js';

export { USAGE } from './usage.js';

export type { CliDeps } from './deps.js';

/**
 * Parses `argv`, runs `init` before anything is read, checks the trust store for a guarded command (ADR 0025 section 3), runs the command and
 * returns its exit code. `--help` is the only command handled before parsing.
 *
 * @remarks A `trust add` command first needs a terminal, before it reads the config or the store. Any other guarded
 *   command reads the config (a read-only step), then the guard runs, so a guarded command without a store touches
 *   no file.
 */
export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  if (argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: OPTIONS,
    });
  } catch (e) {
    process.stderr.write(
      `flowctl: ${parseErrorText(e instanceof Error ? e.message : String(e), Object.keys(OPTIONS), argv)}\n${USAGE}\n`,
    );
    return 2;
  }
  const { values, positionals } = parsed;
  const { name, args } = resolve(positionals);
  if (!isRunnable(name) || !ARITY[name](args.length))
    return usageError(name, positionals);
  try {
    if (name === 'init' || name === NO_CONFIG)
      checkForeignOptions(name, values);
    if (name === 'init') return initCmd(values, write);
    if (name === NO_CONFIG) {
      trustVerifyBundle(args, values, defaultStoreDir(), write);
      return 0;
    }
    precheck(name, args, values);
    const command: { guarded: boolean; storeOnly?: true; interactive?: true } =
      COMMANDS[name];
    if (command.interactive === true && deps.skipTtyCheck !== true) assertTty();
    if (name === 'trust revoke tapflow')
      return revokeTapflowNoConfig(args, values['ci-pin'], deps, write);
    let cfg = loadConfig(values.config);
    const opened = command.guarded ? openFor(name, deps) : undefined;
    let store: TrustStore | undefined;
    let trusted: Trusted | undefined;
    if (opened === MID_ROTATION) store = undefined;
    else if (command.storeOnly === true)
      store = requireStore(opened, values['ci-pin']);
    else if (command.guarded)
      trusted = requireTrust(
        opened,
        { projectDir: cfg.root, flowsDir: cfg.flowsPath },
        values['ci-pin'],
      );
    if (trusted !== undefined) {
      const effective = effectiveConfig(cfg, trusted);
      for (const w of effective.warnings)
        process.stderr.write(`flowctl: warning: ${terminalSafeLines(w)}\n`);
      cfg = effective.cfg;
    }
    return await HANDLERS[name]({ cfg, args, values, trusted, store, deps });
  } catch (e) {
    return reportError(e);
  }
}
