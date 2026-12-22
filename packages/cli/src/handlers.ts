import {
  type LoadedConfig,
  type ProjectSetting,
  cleanupRun,
  login,
  type Trusted,
  TrustError,
  type TrustStore,
} from '@flowctl/core';
import type { Runnable, Values } from './argv.js';
import type { CliDeps } from './deps.js';
import { waitForLogin } from './login-wait.js';
import { mobileRun } from './mobile-run.js';
import { mobileUpload } from './mobile-upload.js';
import { observeCmd } from './observe-cmd.js';
import { replayCmd } from './replay-cmd.js';
import { reconcileCmd } from './reconcile-cmd.js';
import { terminalSafeLines } from './report-error.js';
import { formatCleanup } from './summary.js';
import {
  trustAddEnv,
  trustAddProfile,
  trustAddProject,
  trustHook,
} from './trust-cmd.js';
import { trustExport } from './trust-ci.js';
import { trustInit } from './trust-init.js';
import { trustReplace } from './trust-replace.js';
import { trustAddOrigin } from './trust-origin.js';
import { trustRevokeDestructive } from './trust-destructive.js';
import {
  destructiveOptions,
  trustAddDestructive,
} from './trust-destructive-add.js';
import { trustAddSystem1 } from './trust-system1.js';
import { trustAddTapflow, trustRevokeTapflow } from './trust-tapflow.js';
import { trustRotateOwner } from './trust-key.js';
import { trustKeyAdd } from './trust-key-add.js';
import { trustKeyNew } from './trust-key-new.js';
import { trustKeyRevoke } from './trust-key-revoke.js';
import { trustSetProject, trustAddProductionOrigin } from './trust-settings.js';

/** What a command handler is given. */
export interface Ctx {
  cfg: LoadedConfig;
  args: string[];
  values: Values;
  trusted: Trusted | undefined;
  deps: CliDeps;
  /** The store of a `storeOnly` command, which needs no project entry yet. */
  store?: TrustStore;
}

export const write = (t: string): void => {
  process.stdout.write(t);
};

/** The trust store a guarded handler was given; the registry guarantees it for every guarded command. */
const trustedOf = (c: Ctx): Trusted => {
  if (c.trusted === undefined)
    throw new TrustError('trust_missing', 'No trust store was checked.');
  return c.trusted;
};

/** The store a `storeOnly` handler was given; the registry guarantees it. */
const storeOf = (c: Ctx): TrustStore => {
  if (c.store === undefined)
    throw new TrustError('trust_missing', 'No trust store was checked.');
  return c.store;
};

/** The handler of `trust add default-env | language | locale <value>` for this project. */
const setting =
  (field: ProjectSetting['field']) =>
  (c: Ctx): number => {
    const t = trustedOf(c);
    trustSetProject(
      t.store,
      t.project,
      { field, value: c.args[0] ?? '' },
      write,
    );
    return 0;
  };

/** `trust verify-bundle` reads no config: a runner installs its store before it has any project to read. */
export const NO_CONFIG = 'trust verify-bundle';

export const HANDLERS: Record<
  Exclude<Runnable, 'init' | typeof NO_CONFIG>,
  (c: Ctx) => Promise<number> | number
> = {
  replay: ({ cfg, args, values, trusted }) =>
    replayCmd(cfg, args, values, trusted?.store, write),
  login: async ({ cfg, args, values }) => {
    const path = await login(cfg, {
      warn: (m) => process.stderr.write(`flowctl: ${terminalSafeLines(m)}\n`),
      profile: args[0] ?? '',
      env: values.env,
      waitForUser: waitForLogin,
    });
    process.stderr.write(`Saved session to ${path}\n`);
    return 0;
  },
  cleanup: async (c) => {
    const r = await cleanupRun(c.cfg, c.args[0] ?? '', {
      store: trustedOf(c).store,
    });
    write(
      c.values.json
        ? `${JSON.stringify(r, null, 2)}\n`
        : formatCleanup(c.args[0] ?? '', r),
    );
    return r.leftover.length === 0 && r.tornTail !== true ? 0 : 2;
  },
  observe: ({ cfg, values, trusted }) =>
    observeCmd(cfg, values, trusted?.store, write),
  reconcile: ({ cfg, args, values }) => reconcileCmd(cfg, args, values, write),
  'mobile upload': ({ cfg, values, deps }) =>
    mobileUpload(cfg, values, deps, write),
  'mobile run': ({ cfg, values, deps }) => mobileRun(cfg, values, deps, write),
  'trust init': ({ cfg, values }) => {
    (values.replace ? trustReplace : trustInit)(
      cfg,
      write,
      values['anchor-dir'],
    );
    return 0;
  },
  'trust export': (c) => {
    trustExport(storeOf(c), c.args, c.values, write);
    return 0;
  },
  'trust hook': (c) => {
    trustHook(
      c.cfg,
      trustedOf(c).store,
      c.args,
      { env: c.values['hook-env'] ?? [], pins: c.values.pin ?? [] },
      write,
    );
    return 0;
  },
  'trust add env': (c) => {
    trustAddEnv(c.cfg, trustedOf(c).store, c.args[0] ?? '', write);
    return 0;
  },
  'trust add default-env': setting('defaultEnv'),
  'trust add language': setting('language'),
  'trust add locale': setting('locale'),
  'trust add production-origin': (c) => {
    trustAddProductionOrigin(trustedOf(c).store, c.args[0] ?? '', write);
    return 0;
  },
  'trust add project': (c) => {
    trustAddProject(c.cfg, storeOf(c), c.args[0], write);
    return 0;
  },
  'trust add origin': (c) => {
    trustAddOrigin(trustedOf(c).store, c.args, write);
    return 0;
  },
  'trust add system1': (c) => {
    trustAddSystem1(trustedOf(c).store, c.args, write);
    return 0;
  },
  'trust add tapflow': (c) => {
    trustAddTapflow(trustedOf(c).store, c.args, write);
    return 0;
  },
  'trust key rotate-owner': () => {
    trustRotateOwner(write);
    return 0;
  },
  'trust key new': (c) => {
    trustKeyNew(storeOf(c), c.values, write);
    return 0;
  },
  'trust key add': (c) => {
    trustKeyAdd(storeOf(c), c.args[0] ?? '', c.values, write);
    return 0;
  },
  'trust key revoke': (c) => {
    trustKeyRevoke(storeOf(c), c.args[0] ?? '', c.values, write);
    return 0;
  },
  'trust add destructive': (c) => {
    const o = destructiveOptions(c.values);
    trustAddDestructive(c.cfg, trustedOf(c).store, c.args, o, write);
    return 0;
  },
  'trust revoke tapflow': (c) => {
    trustRevokeTapflow(storeOf(c), c.args, write);
    return 0;
  },
  'trust revoke destructive': (c) => {
    trustRevokeDestructive(c.cfg, trustedOf(c).store, c.args[0] ?? '', write);
    return 0;
  },
  'trust add profile': (c) => {
    const [profile = '', name = '', kind = ''] = c.args;
    trustAddProfile(c.cfg, trustedOf(c).store, { profile, name, kind }, write);
    return 0;
  },
};
